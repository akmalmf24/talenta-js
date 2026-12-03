frida -U -f co.talenta -l flutter-ssl-bypass.js --no-pause


source ~/frida-venv/bin/activate



# sekali saja, kalau belum ada frida-tools:
pip3 install frida-tools

cd Development/talenta/frida-scripts

# Opsi A: attach ke proses yang sedang jalan (pid bisa beda tiap relaunch, cek dulu)
adb shell pidof co.talenta
frida -U -p <PID> -l flutter-ssl-bypass.js

# Opsi B: spawn ulang dari splash (lebih aman karena script ke-load sebelum init SSL)
frida -U -f co.talenta -l flutter-ssl-bypass.js 