# RC Cybertruck

A toy RC Cybertruck from Christmas 2026 that Claude can drive, and that anyone at the Mac can drive with the arrow keys while watching from its roof. An ESP32 with a camera is taped to the car. It streams video over Wi-Fi and imitates the car's own 27 MHz remote. Nothing inside the car or the remote was changed.

<img src="images/car-with-esp32.jpg" alt="The car with an iPhone and the ESP32 on its roof" width="600"><br><em>iPhone Duo being used only as a $2k USB battery pack</em>

![The control page with live video and arrow keys, next to the chat](images/screen-driving-view.jpg)<br><em>The control page next to the chat, with the view from the roof of the car</em>

## Driving

    bun car.ts web                                  # the page, at http://localhost:8127
    bun car.ts drive forward:1 wait:1 left:0.5      # moves and seconds
    bun car.ts status

- Hold an arrow key to drive, or two for a diagonal. The car stops when you let go, leave the window or lose the connection. The page repeats the move every 100 ms, and the ESP32 stops 300 ms after the last one.
- **Load car program** shows up after the ESP32 lost power, and takes about 25 seconds.
- **Flip picture** turns the video upside down.
- The moves are `forward`, `backward`, `left`, `right`, `forward-left`, `forward-right`, `backward-left` and `backward-right`. `mhz=27.1` before a move changes the frequency, from 26.96 to 27.28.
- Stop the page before using `drive` or `status`. The ESP32 talks to one program at a time, and the page takes it back.

The page only answers to this Mac. Its output goes to `~/.cache/rc-car/web.log` when started with `nohup bun car.ts web > ~/.cache/rc-car/web.log 2>&1 &`.

## How it went, December 27, 2026

It took 42 minutes from the first message to the car moving, and 65 minutes to the page with live video. Claude was working for about 21 of the first 42 minutes. The rest went mostly to moving antennas, holding sticks and finding a wire.

| Hawaii time | Since the start | |
| --- | --- | --- |
| 8:28 | 0:00 | "i got this rc car for xmas. how can i make you be able to control it?" |
| 8:29 | 0:01 | A dongle can hear 27 MHz, but it cannot send |
| 8:35 | 0:07 | The preamp is off and the big antenna is connected |
| 8:39 | 0:11 | The training page is ready, but the dongle's USB connection is too slow |
| 8:45 | 0:17 | The dongle works again |
| 8:47 | 0:19 | All eight moves are recorded and decoded |
| 8:50 | 0:22 | The ESP32 is free to use |
| 8:54 | 0:26 | The ESP32 runs the car program |
| 9:03 | 0:35 | The wire is on |
| 9:07 | 0:39 | The ESP32 is plugged in too |
| 9:09 | 0:41 | The antenna hears the same code from the ESP32 as from the remote |
| **9:10** | **0:42** | **The car drives forward and turns left** |
| 9:15 | 0:47 | The preamp is back on and the ship receiver runs again |
| 9:22 | 0:54 | "it has a camera. have it stream a video to a webui" |
| 9:25 | 0:57 | The ESP32's camera works |
| 9:33 | 1:05 | The page is finished, with live video and arrow keys |
| 9:50 | 1:22 | The screenshot above, with the camera down at floor level |
| 10:32 | 2:04 | "it worked!" |
| 10:35 | 2:07 | This repo is on GitHub |

The times come from the chat's log.

### 1. The present (8:28)

| | |
| --- | --- |
| ![The car](images/car.jpg)<br><em>The present</em> | ![The underside of the car](images/car-underside.jpg)<br><em>The underside, with the battery door and the power switch</em> |
| ![The remote](images/remote.jpg)<br><em>The remote: left stick to drive, right stick to steer</em> | ![The back of the remote](images/remote-back.jpg)<br><em>The clue on the back: 27 MHz</em> |

The back of the remote says 27 MHz. The first idea was to use one of the RTL-SDR dongles on a laptop here, which normally listen to planes and ships. They can only receive, so the plan became to learn the remote's signal with a dongle and find something else to send it.

### 2. Listening to the remote (8:32 to 8:47)

We borrowed the ship (AIS) dongle, took its 162 MHz preamp off because that filters out 27 MHz, and connected the big antenna directly. A small web page called out each move while the dongle recorded.

<img src="images/screen-training-page.jpg" alt="The training page in the chat" width="450"><br><em>The page that said which move to hold while the dongle recorded</em>

After the antenna swap the dongle delivered nothing. It still showed up and opened normally, but its USB connection had dropped from 480 to 12 Mbps. Resetting it in software did not help. Unplugging and replugging it did.

Then all eight stick moves were recorded in one go. The center button sent nothing.

### 3. The code (8:47)

It matches the TX-2B, a chip in many cheap RC toys. The remote switches its carrier on and off: 4 long pulses, then a number of short ones that says which move it is, over and over while a stick is held.

![One frame of each of the eight moves, with 4 long pulses and then 10 to 64 short ones](images/code-moves.svg)<br><em>One frame of each move, drawn from the recordings</em>

| Move | Short pulses | Frames that decoded right | Remote's frequency |
| --- | --- | --- | --- |
| forward | 10 | 125 of 130 | 27.305 MHz |
| forward-left | 28 | 62 of 64 | 27.309 MHz |
| forward-right | 34 | 54 of 56 | 27.310 MHz |
| backward | 40 | 48 of 48 | 27.304 MHz |
| backward-right | 46 | 43 of 43 | 27.307 MHz |
| backward-left | 52 | 38 of 38 | 27.310 MHz |
| left | 58 | 35 of 35 | 27.303 MHz |
| right | 64 | 30 of 32 | 27.300 MHz |

Each recording is 2.5 seconds long. Most of the wrong frames were only one short pulse off.

- A long pulse is 1.58 ms on, a short one 0.52 ms, each followed by 0.53 ms off.
- The remote sends at 27.300 to 27.310 MHz and drifts a little. The car also accepts 27.145 MHz, which is what the ESP32 uses.

### 4. Sending it with an ESP32 (8:50 to 9:10)

Another project had a XIAO ESP32S3 Sense to lend. One of its pins can make 27.145 MHz without extra parts, by dividing the chip's 240 MHz clock by 8.84. A timer switches that on and off in the remote's rhythm. A short wire on `D4` is the antenna.

| | |
| --- | --- |
| ![The wire on the ESP32](images/esp32-wire.jpg)<br><em>The antenna: some wire through the D4 hole</em> | ![The ESP32 with its wire](images/esp32-wire-setup.jpg)<br><em>The whole transmitter, not plugged in yet, next to a drone controller</em> |

In the second picture we wondered why it did not answer. It was not plugged in.

Without the wire the big antenna heard nothing. With it, the signal was 28 dB above the background and had the same pulses as the remote. The car drove forward and turned left on the first try.

![The move forward from the remote and from the ESP32, with the same 4 long and 10 short pulses](images/code-forward.svg)<br><em>The same move from the remote and from the ESP32. The ESP32's signal was weaker at the big antenna, so this is an average of many frames. Each row has its own scale.</em>

### 5. The camera and the page (9:22 to 9:33)

The ESP32 also has a camera, so it got a page with live video and arrow keys. The camera needs the clock that made the 27 MHz, so that moved to the audio clock.

![The control page next to the chat](images/screen-working-together.jpg)<br><em>Live video next to the chat, before the camera was on the car</em>

Loading the program right after a restart failed at first. The likely cause was the page itself: connection attempts from while the ESP32 was off could get through later and interrupt the update. They now give up, and the installer tries again by itself.

Then the ESP32 went on the roof, with an iPhone Duo to power it. That also took care of the short range, because the transmitter rides along.

<img src="images/car-in-the-living-room.jpg" alt="The car in the living room" width="600"><br><em>Out for a drive, with the $2k battery pack on the roof</em>

## Setup

You need [Bun](https://bun.sh), a XIAO ESP32S3 Sense with its Wi-Fi antenna and a short wire on `D4`, and three things in `~/.cache/rc-car`. This is how to make them on a Mac:

    mkdir -p ~/.cache/rc-car && cd ~/.cache/rc-car
    git clone -b v5.5.7 --depth 1 --recursive --shallow-submodules https://github.com/espressif/esp-idf
    export IDF_TOOLS_PATH=~/.cache/rc-car/esp-idf-tools
    esp-idf/install.sh esp32s3
    python3 esp-idf/tools/idf_tools.py install cmake ninja
    printf '#define WIFI_SSID "%s"\n#define WIFI_PASSWORD "%s"\n#define LINK_SECRET "%s"\n' 'your Wi-Fi' 'its password' "$(openssl rand -hex 24)" > secrets.h

`LINK_SECRET` can be any letters and numbers. The ESP32 only listens to programs that know it. A Wi-Fi password with quotes or backslashes needs a `\` before each of them in `secrets.h`.

Leave `D3` free, because the signal comes out there too. Use a Wi-Fi network that you trust: the video and the moves are not encrypted, and neither is the program that `bun car.ts install` sends, which has the Wi-Fi password in it.

Then plug the ESP32 into the Mac and run this in the repo, with the port that `ls /dev/cu.usbmodem*` shows:

    bun car.ts build flash -p /dev/cu.usbmodem1101

Set `ESP32_HOST` to the address that your router gave the ESP32, which calls itself `mini4k-esp32`. The default is `192.168.1.142`.

### Sharing the ESP32 with another project

Here the ESP32 is on loan from another project, a drone, which can take new programs over Wi-Fi. `bun car.ts install` and **Load car program** use that, so they do not work on an ESP32 that only has the car program.

- `bun car.ts build` builds the car program, and `bun car.ts install` sends it over Wi-Fi.
- The car program goes in the ESP32's spare slot and is never marked as good. **Any restart or power loss brings the other project's program back**, which is why the car program has to be loaded again.
- The ESP32 talks to one program at a time, so only one of the two projects can use it at once.
- **To give the ESP32 back,** stop the page and run `bun car.ts release`.

### Good to know

- `bun run check` bundles the TypeScript and decodes the remote's recordings again.

### The radio

This is a homemade transmitter, and nobody has measured how strong it is. In the US, small devices like this may use 26.96 to 27.28 MHz, up to a limited strength ([47 CFR 15.227](https://www.law.cornell.edu/cfr/text/47/15.227)). Other countries have their own rules, so check yours.

The output is an unfiltered square wave, so it also makes weaker signals at multiples of 27.145 MHz. One of them is 135.7 MHz, which aircraft radios use. Keep the wire short, and stop if it interferes with anything.

### Files

| File | Does |
| --- | --- |
| `car.ts` | The commands, and the pulse counts |
| `web.ts`, `web/` | The control page |
| `link.ts` | The Wi-Fi connection with the ESP32, copied from the other project |
| `esp32/main/main.c` | The ESP32's program: camera, 27 MHz signal and Wi-Fi |
| `training/server.ts` | The page that recorded the remote |
| `training/takes/` | The recordings: 8-bit IQ, 1.024 million samples a second, centered on 27.4 MHz |
| `training/refine.ts` | Decodes the remote's recordings |
| `training/plot.ts` | Draws the two diagrams from the recordings |
| `training/hear.sh` | Records and decodes what the ESP32 sends |
| `training/fold.ts`, `narrow.ts`, `faint.ts` | For the ESP32's weaker signal: average all frames, count pulses, or look for a carrier |

`training/server.ts` and `training/hear.sh` run `rtl_sdr` on another computer over SSH, inside the image of a Docker container called `shipfeeder`. Set `RECEIVER` to that computer's SSH name. Here they also need `shipfeeder` stopped, the preamp's power off and the preamp taken out. `FAKE=1 bun training/server.ts` tries the page with a simulated remote.

`measured` in `bun car.ts status` is the frequency that the ESP32 counted at its own pin when it started. It reads about 0.3% low, because about 3 of the 1000 microseconds are lost.

## License

[MIT](LICENSE)
