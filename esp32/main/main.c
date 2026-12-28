// Streams the camera to the Mac and sends the toy car's 27 MHz code from GPIO 4 and 5 (D4 is 4 on some boards and 5 on a XIAO). It runs from the spare slot of another project's ESP32 and never marks itself as good, so
// any restart or power loss brings that project's program back.
//
// Same link as the other project's: port 8820, 16 random bytes answered with their HMAC-SHA256, then records of 1 byte kind, 4 length, content.
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/param.h>
#include "driver/gpio.h"
#include "driver/gptimer.h"
#include "driver/pulse_cnt.h"
#include "esp_cpu.h"
#include "esp_private/periph_ctrl.h"
#include "esp_random.h"
#include "esp_rom_gpio.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "hal/hal_utils.h"
#include "hal/i2s_ll.h"
#include "esp_camera.h"
#include "lwip/sockets.h"
#include "mbedtls/md.h"
#include "nvs_flash.h"
#include "secrets.h"
#include "soc/gpio_sig_map.h"
#include "soc/gpio_struct.h"

enum { NOTE = 2, STATS = 3, RESTART = 7, DRIVE = 20, TUNE = 21, PICTURE = 22 };
enum { PORT = 8820, PIN = GPIO_NUM_4, PIN_TOO = GPIO_NUM_5, END_CODE = 4, END_FRAMES = 3, LONGEST = 3000 };
enum { LONG_ON = 1580, SHORT_ON = 525, OFF = 530 }; // us, measured on the remote

static volatile uint32_t pulses, until; // what to send, and when to stop in ms
static volatile uint32_t frames;
static volatile bool keyed;
static atomic_uint wifi_lost_at;
static uint32_t tuned, measured;
static volatile int client = -1; // the Mac's connection. Closed only by the main task, while it holds the lock
static SemaphoreHandle_t client_lock;
static const char *camera = "starting";

static uint32_t now_ms(void) { return esp_timer_get_time() / 1000; }

static inline void IRAM_ATTR key(bool on) {
    GPIO.func_out_sel_cfg[PIN].func_sel = GPIO.func_out_sel_cfg[PIN_TOO].func_sel = on ? I2S0_MCLK_OUT_IDX : SIG_GPIO_OUT_IDX; // their own level is low
    keyed = on;
}

/// Runs at every edge. A frame is 4 long pulses and then as many short ones as the move has.
static bool IRAM_ATTR on_edge(gptimer_handle_t timer, const gptimer_alarm_event_data_t *event, void *unused) {
    static uint32_t count, sending, ending;
    static bool on;
    uint32_t wait = 1000;
    if (on) {
        key(on = false);
        wait = OFF;
        if (++count == 4 + sending) {
            count = 0;
            frames++;
            if (sending == END_CODE) ending--;
        }
    } else {
        if (!count) {
            const bool wanted = pulses && (int32_t)(until - now_ms()) > 0;
            if (wanted) {
                sending = pulses;
                ending = END_FRAMES;
            } else {
                pulses = 0;
                sending = ending ? END_CODE : 0;
            }
        }
        if (sending) {
            key(on = true);
            wait = count < 4 ? LONG_ON : SHORT_ON;
        }
    }
    gptimer_set_alarm_action(timer, &(gptimer_alarm_config_t){.alarm_count = event->alarm_value + wait});
    return false;
}

/// The audio clock makes the carrier, because the camera needs the camera clock: 240 MHz / (n + b/a), with the closest fraction.
static void tune(uint32_t hz) {
    hal_utils_clk_div_t divider;
    const hal_utils_clk_info_t wanted = {.src_freq_hz = 240000000, .exp_freq_hz = hz, .max_integ = I2S_LL_CLK_FRAC_DIV_N_MAX, .min_integ = 2, .max_fract = I2S_LL_CLK_FRAC_DIV_AB_MAX};
    tuned = hal_utils_calc_clk_div_frac_accurate(&wanted, &divider);
    i2s_ll_tx_set_mclk(&I2S0, &divider);
    i2s_ll_tx_update(&I2S0);
}

/// Counts what really comes out of the pin during a millisecond.
static uint32_t measure(void) {
    pcnt_unit_handle_t unit;
    pcnt_channel_handle_t channel;
    int count = 0;
    ESP_ERROR_CHECK(pcnt_new_unit(&(pcnt_unit_config_t){.low_limit = -1, .high_limit = 32767}, &unit));
    ESP_ERROR_CHECK(pcnt_new_channel(unit, &(pcnt_chan_config_t){.edge_gpio_num = PIN_TOO, .level_gpio_num = -1}, &channel));
    ESP_ERROR_CHECK(pcnt_channel_set_edge_action(channel, PCNT_CHANNEL_EDGE_ACTION_INCREASE, PCNT_CHANNEL_EDGE_ACTION_HOLD));
    ESP_ERROR_CHECK(gpio_set_direction(PIN_TOO, GPIO_MODE_INPUT_OUTPUT));
    ESP_ERROR_CHECK(pcnt_unit_enable(unit));
    ESP_ERROR_CHECK(pcnt_unit_clear_count(unit));
    ESP_ERROR_CHECK(pcnt_unit_start(unit));
    static portMUX_TYPE alone = portMUX_INITIALIZER_UNLOCKED;
    portENTER_CRITICAL(&alone);
    const uint32_t start = esp_cpu_get_cycle_count();
    key(true);
    while (esp_cpu_get_cycle_count() - start < 240000) {} // at 240 MHz
    key(false);
    const uint32_t cycles = esp_cpu_get_cycle_count() - start;
    portEXIT_CRITICAL(&alone);
    pcnt_unit_get_count(unit, &count);
    pcnt_unit_stop(unit);
    pcnt_unit_disable(unit);
    pcnt_del_channel(channel);
    pcnt_del_unit(unit);
    return (uint64_t)count * 240000000 / cycles;
}

/// Runs on the core without the Wi-Fi and the camera, so that they do not delay the pulses.
static void start_radio(void *unused) {
    gpio_config(&(gpio_config_t){.pin_bit_mask = 1ULL << PIN | 1ULL << PIN_TOO, .mode = GPIO_MODE_OUTPUT});
    for (int pin = PIN; pin <= PIN_TOO; pin++) {
        gpio_set_level(pin, 0);
        gpio_set_drive_capability(pin, GPIO_DRIVE_CAP_2);
    }
    PERIPH_RCC_ATOMIC() {
        i2s_ll_enable_bus_clock(0, true);
        i2s_ll_reset_register(0);
        i2s_ll_enable_core_clock(&I2S0, true);
        i2s_ll_tx_clk_set_src(&I2S0, I2S_CLK_SRC_PLL_240M);
        i2s_ll_mclk_bind_to_tx_clk(&I2S0);
    }
    i2s_ll_tx_enable_clock(&I2S0);
    tune(27145000);
    measured = measure();
    gptimer_handle_t timer;
    ESP_ERROR_CHECK(gptimer_new_timer(&(gptimer_config_t){.clk_src = GPTIMER_CLK_SRC_DEFAULT, .direction = GPTIMER_COUNT_UP, .resolution_hz = 1000000}, &timer));
    ESP_ERROR_CHECK(gptimer_register_event_callbacks(timer, &(gptimer_event_callbacks_t){.on_alarm = on_edge}, NULL));
    ESP_ERROR_CHECK(gptimer_set_alarm_action(timer, &(gptimer_alarm_config_t){.alarm_count = 1000}));
    ESP_ERROR_CHECK(gptimer_enable(timer));
    ESP_ERROR_CHECK(gptimer_start(timer));
    vTaskDelete(NULL);
}

static bool all(int socket, void *data, size_t length, bool out) {
    for (char *at = data; length;) {
        const int n = out ? send(socket, at, length, 0) : recv(socket, at, length, 0);
        if (n <= 0) return false;
        at += n;
        length -= n;
    }
    return true;
}

static bool record(int socket, uint8_t kind, const void *data, uint32_t length) {
    uint8_t head[5] = {kind};
    memcpy(head + 1, &length, 4);
    return all(socket, head, 5, true) && all(socket, (void *)data, length, true);
}

static bool is_the_mac(int socket) {
    uint8_t question[16], answer[32], expected[32], difference = 0;
    esp_fill_random(question, sizeof(question));
    if (!all(socket, question, sizeof(question), true) || !all(socket, answer, sizeof(answer), false)) return false;
    mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), (const uint8_t *)LINK_SECRET, strlen(LINK_SECRET), question, sizeof(question), expected);
    for (int i = 0; i < 32; i++) difference |= answer[i] ^ expected[i];
    return !difference;
}

static bool handle(int socket) {
    uint8_t head[5];
    uint32_t length, data[2] = {0};
    if (!all(socket, head, 5, false)) return false;
    memcpy(&length, head + 1, 4);
    if (length > sizeof(data) || !all(socket, data, length, false)) return false; // nothing of the other project's fits, so its Mac program is hung up on
    if (head[0] == DRIVE && length == 8) {
        if (data[0] > 100) return false;
        until = now_ms() + MIN(data[1], LONGEST);
        pulses = data[1] ? data[0] : 0;
    } else if (head[0] == TUNE && length == 4) {
        if (data[0] < 26960000 || data[0] > 27280000) return false; // the US band for this
        if (pulses) return false;
        tune(data[0]);
        measured = measure();
    } else if (head[0] == RESTART) {
        esp_restart();
    } else return false;
    return true;
}

static void start_camera(void) {
    const camera_config_t config = { // the XIAO ESP32S3 Sense
        .pin_pwdn = -1, .pin_reset = -1, .pin_xclk = 10, .pin_sccb_sda = 40, .pin_sccb_scl = 39,
        .pin_d7 = 48, .pin_d6 = 11, .pin_d5 = 12, .pin_d4 = 14, .pin_d3 = 16, .pin_d2 = 18, .pin_d1 = 17, .pin_d0 = 15,
        .pin_vsync = 38, .pin_href = 47, .pin_pclk = 13, .xclk_freq_hz = 20000000,
        .pixel_format = PIXFORMAT_JPEG, .frame_size = FRAMESIZE_VGA, .jpeg_quality = 12, .fb_count = 3,
        .fb_location = CAMERA_FB_IN_PSRAM, .grab_mode = CAMERA_GRAB_LATEST,
    };
    const esp_err_t error = esp_camera_init(&config);
    sensor_t *sensor = error ? NULL : esp_camera_sensor_get();
    camera_sensor_info_t *info = sensor ? esp_camera_sensor_get_info(&sensor->id) : NULL;
    camera = error ? esp_err_to_name(error) : info ? info->name : "unknown";
}

/// Sends pictures and once in a while the stats. Only the main task reads and closes the connection.
static void send_task(void *unused) {
    start_camera();
    uint32_t told = 0, pictures = 0;
    while (true) {
        camera_fb_t *picture = client >= 0 && esp_camera_sensor_get() ? esp_camera_fb_get() : NULL;
        if (!picture) vTaskDelay(pdMS_TO_TICKS(50));
        xSemaphoreTake(client_lock, portMAX_DELAY);
        const int socket = client;
        bool ok = socket >= 0;
        if (ok && picture) ok = record(socket, PICTURE, picture->buf, picture->len), pictures++;
        if (ok && now_ms() - told > 500) {
            told = now_ms();
            wifi_ap_record_t ap = {0};
            esp_wifi_sta_get_ap_info(&ap);
            char text[224];
            const int length = snprintf(text, sizeof(text), "{\"program\":\"rc-car\",\"camera\":\"%s\",\"pictures\":%u,\"pulses\":%u,\"frames\":%u,\"hz\":%u,\"measured\":%u,\"signal\":%d,\"seconds\":%u}",
                                        camera, (unsigned)pictures, (unsigned)pulses, (unsigned)frames, (unsigned)tuned, (unsigned)measured, ap.rssi, (unsigned)(told / 1000));
            ok = record(socket, STATS, text, length);
        }
        if (!ok && socket >= 0) shutdown(socket, SHUT_RDWR); // the main task notices and closes it
        xSemaphoreGive(client_lock);
        if (picture) esp_camera_fb_return(picture);
    }
}

static void hang_up(void) {
    pulses = 0;
    if (client < 0) return;
    shutdown(client, SHUT_RDWR); // ends a send that waits
    xSemaphoreTake(client_lock, portMAX_DELAY);
    close(client);
    client = -1;
    xSemaphoreGive(client_lock);
}

static void on_wifi(void *unused, esp_event_base_t base, int32_t id, void *data) {
    if (base == IP_EVENT) wifi_lost_at = 0;
    else if (id == WIFI_EVENT_STA_START) esp_wifi_connect();
    else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        if (!wifi_lost_at) wifi_lost_at = now_ms() | 1;
        esp_wifi_connect();
    }
}

void app_main(void) {
    client_lock = xSemaphoreCreateMutex();
    xTaskCreatePinnedToCore(start_radio, "radio", 4096, NULL, 10, NULL, 1);
    ESP_ERROR_CHECK(nvs_flash_init());
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_set_hostname(esp_netif_create_default_wifi_sta(), "mini4k-esp32");
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, NULL));
    wifi_config_t wifi = {.sta = {.ssid = WIFI_SSID, .password = WIFI_PASSWORD, .scan_method = WIFI_ALL_CHANNEL_SCAN, .sort_method = WIFI_CONNECT_AP_BY_SIGNAL}};
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi));
    wifi_lost_at = now_ms() | 1;
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));

    xTaskCreatePinnedToCore(send_task, "send", 6144, NULL, 5, NULL, 1);
    int door = socket(AF_INET, SOCK_STREAM, 0), yes = 1;
    setsockopt(door, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct sockaddr_in address = {.sin_family = AF_INET, .sin_port = htons(PORT)};
    ESP_ERROR_CHECK(bind(door, (struct sockaddr *)&address, sizeof(address)) || listen(door, 2) ? ESP_FAIL : ESP_OK);
    esp_task_wdt_add(NULL);
    while (true) {
        esp_task_wdt_reset();
        const uint32_t lost = wifi_lost_at;
        if (lost && now_ms() - lost > 30000) esp_restart(); // back to the other project's program, which can be reached some other way
        fd_set wanted;
        FD_ZERO(&wanted);
        FD_SET(door, &wanted);
        if (client >= 0) FD_SET(client, &wanted);
        const int ready = select(MAX(door, client) + 1, &wanted, NULL, NULL, &(struct timeval){.tv_usec = 200000});
        if (ready > 0 && client >= 0 && FD_ISSET(client, &wanted) && !handle(client)) hang_up();
        if (ready <= 0 || !FD_ISSET(door, &wanted)) continue;
        const int next = accept(door, NULL, NULL);
        if (next < 0) continue;
        setsockopt(next, SOL_SOCKET, SO_RCVTIMEO, &(struct timeval){.tv_sec = 1}, sizeof(struct timeval));
        setsockopt(next, SOL_SOCKET, SO_SNDTIMEO, &(struct timeval){.tv_sec = 1}, sizeof(struct timeval));
        setsockopt(next, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof(yes));
        if (!is_the_mac(next)) {
            close(next);
            continue;
        }
        hang_up();
        client = next;
    }
}
