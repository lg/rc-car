#!/bin/bash
# Usage: RECEIVER=<ssh name> hear.sh <move> [mhz]. Records what the ESP32 sends with the AIS dongle and decodes it, to compare with the remote.
set -euo pipefail; cd "$(dirname "$0")"; move=$1 receiver=${RECEIVER:?Set it to the SSH name of the computer with the RTL-SDR dongle} mhz=${2:-27.145}
ssh -o ConnectTimeout=10 -o BatchMode=yes "$receiver" "docker rm -f rc-capture >/dev/null 2>&1; timeout -k 5 20 docker run --rm --name rc-capture --log-driver none --cpuset-cpus 0-3 --device /dev/bus/usb --entrypoint rtl_sdr \$(docker inspect -f '{{.Config.Image}}' shipfeeder) -d 00000001 -f 27400000 -s 1024000 -g ${GAIN:-20} -n 6144000 - 2>/dev/null" > /tmp/rc-hear.iq & 
sleep 2.5; bun ../car.ts drive "mhz=$mhz" "$move:4"; wait
bun -e 'const b=new Uint8Array(await Bun.file("/tmp/rc-hear.iq").arrayBuffer());console.log("recorded",(b.length/2048000).toFixed(1),"s");await Bun.write("takes/esp32.iq",b.slice(Math.floor(b.length*.55/2)*2,Math.floor(b.length*.85/2)*2))'
bun -e 'import {decode,load} from "./decode";const d=decode(await load("takes/esp32.iq"),27400000,1024000);console.log(`strongest ${(d.freq/1e6).toFixed(4)} MHz, ${d.snr.toFixed(0)} dB above background, level ${d.lo.toFixed(2)} to ${d.hi.toFixed(2)}, clipped ${d.clipped.toFixed(1)}%`)'
bun narrow.ts takes/esp32.iq "$(bun -e "console.log($mhz*1e6)")"
