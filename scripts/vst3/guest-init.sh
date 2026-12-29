#!/bin/busybox sh
# Runs only as PID 1 in the disposable emulated Linux guest.
export PATH=/bin:/usr/bin HOME=/root USER=root LOGNAME=root LANG=C.UTF-8 LC_ALL=C.UTF-8
/bin/busybox mount -t proc proc /proc
/bin/busybox mount -t devtmpfs devtmpfs /dev
/bin/busybox mount -t sysfs sysfs /sys
exec >/dev/ttyS0 2>&1 </dev/null
echo lab/graphics
/bin/busybox mkdir -p /share /tmp/.X11-unix /var/lib/xkb /var/cache/fontconfig /var/log /var/run /app/OpenUtility.vst3/Contents/x86_64-win
/bin/busybox chmod 1777 /tmp/.X11-unix
for module in netfs fscache 9pnet 9pnet_virtio 9p
do
  /bin/busybox insmod /app/$module.ko
done
/bin/busybox mount -t 9p -o trans=virtio,version=9p2000.L host9p /share || echo lab/error-mount
/bin/busybox cp /share/device /app/OpenUtility.vst3/Contents/x86_64-win/OpenUtility.vst3 || echo lab/error-device
export DISPLAY=:9 WINEPREFIX=/root/test WINEARCH=win64 WINEDLLOVERRIDES="mscoree,mshtml=" WINEDEBUG=-all
/usr/bin/Xvfb :9 -noreset -nolisten tcp -screen 0 800x600x24 2>/tmp/screen.log &
/bin/busybox sleep 3
if [ ! -S /tmp/.X11-unix/X9 ]; then echo lab/error-screen; fi
echo lab/start
cd /app
wine64 /app/host.exe >/tmp/report 2>&1
echo lab/closed
/bin/busybox sleep 60
/bin/busybox poweroff -f
