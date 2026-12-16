# เชื่อมเครื่องกับ ModelVoyage

ผู้ดูแลเพิ่มเซิร์ฟเวอร์ในหน้า ModelVoyage หนึ่งรายการต่อเครื่อง ใช้รหัสของเครื่องนั้นเท่านั้น ติดตั้งตัวรายงานครั้งเดียวบนเครื่อง Linux ที่จะวัดผล หลังจากเชื่อมต่อแล้วผู้ใช้ดูสถานะได้จากหน้าเว็บโดยไม่ต้องใช้ terminal เครื่องที่ยังไม่มีตัวรายงานจะยังไม่มีข้อมูลสด

From the release root on the observed host use Python 3.10+ and a trusted TLS origin. Enter only the host credential at the hidden prompt. This foreground test keeps no credential on disk.

```sh
python3 -B ops/voyage.py --url https://control.example.org --pair --once --probe ollama=11434 --probe llama.cpp=8080
```

Omit --once for foreground monitoring. Default interval is 15 seconds plus collection time. Repeated --probe options select distinct HTTP ports on 127.0.0.1. With no options the observer tries Ollama port 11434 and silently ignores an absent initial listener. Configure explicit probes to report failed discovery from startup. Use trusted local runtimes only. This version expects unauthenticated metadata routes on loopback. Keep runtime inference access restricted independently. TLS verification uses the operating system trust store. Only numerical loopback IPs allow HTTP for tests. Redirects and proxy lookup are disabled.

## Persistent service

For an approved host with systemd 247+, a video group, /usr/bin/python3 and GPU device access as appropriate, edit ORIGIN and PROBES in the example before use. Run as administrator in Bash. The token is read from the terminal and stored outside the release. No token belongs in the command line or a deployment log.

```bash
install -d -m 0700 /etc/modelvoyage
install -D -m 0644 ops/voyage.py /opt/modelvoyage/voyage.py
install -m 0644 ops/modelvoyage.service /etc/systemd/system/
printf '%s\n' 'ORIGIN=https://control.example.org' 'PROBES=--probe ollama=11434 --probe vllm=8000' >/etc/modelvoyage/node.conf
( set +x; umask 077; read -rs -p 'Observer token ' token && printf '%s' "$token" >/etc/modelvoyage/token )
systemctl daemon-reload
systemctl enable --now modelvoyage.service
systemctl restart modelvoyage.service
journalctl -u modelvoyage.service -n 10
```

Check the latest receipt in the dashboard. For rotation replace the credential and restart. For removal stop and disable the service, revoke the host credential centrally, then remove the dedicated credential file. Do not expose the observer credential to inference clients.

## Interpretation

- /proc provides host CPU busy %, RAM in MiB excluding available memory, uptime in seconds, summed non-loopback interface bytes per second including virtual interfaces. Disk totals refer to / or the single filesystem selected by --mount. Run directly on the host. Container namespaces can obscure actual utilization.
- nvidia-smi provides per-device UUID, utilization %, memory in MiB, Celsius and watts where supported. Missing telemetry is not free capacity. These observations confer no resource grants.
- [Ollama](https://docs.ollama.com/api/ps) inventory combines /api/tags and /api/ps. Loaded means present in /api/ps. openai, llama.cpp and vllm use /v1/models for advertised availability only. Probe latency measures inventory HTTP time, **not generation latency**. Model names are sent to the control plane. Set non-sensitive, unique aliases across runtimes. Duplicate names use the first probe and an issue flags omissions.
- [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) optional /metrics gives deferred queue and predicted tokens/s. [vLLM](https://docs.vllm.ai/en/latest/usage/metrics/) reports waiting requests, cumulative successful requests and wall-clock generation tokens/s between valid counter samples where exported. Model-labelled series are summed. Unlabelled data requires a single model. Missing metrics remain unknown. Discovery failures report an issue and flag previously seen models as error until the next successful probe. No prompts, generated content or weights are requested.
- Run `python3 -B ops/test_voyage.py -v` for live Linux counters, local HTTP fixtures, redirect denial and synthetic GPU parser checks. These tests do not qualify systemd, NVIDIA hardware or real model runtimes.

## การใช้งานประจำวัน

หลังผู้ดูแลตั้งค่าครั้งแรก เปิดหน้าแรกหลังเข้าสู่ระบบ เลือกเพิ่มเซิร์ฟเวอร์ ระบุชื่อ เลือกระบบที่ใช้รันและพอร์ต แล้วให้ผู้ดูแลเครื่องเชื่อมตัวรายงานด้วยรหัสเฉพาะเครื่อง อย่าส่งรหัสทางแชตสาธารณะ เก็บรหัสเหมือนรหัสผ่านจนกว่าจะหมุนรหัส หากเปลี่ยน OWNER_TOKEN ให้จับคู่ใหม่ทุกเครื่อง

เลือกเพิ่มโมเดล เลือกเซิร์ฟเวอร์แล้วเลือกชื่อที่ตรวจพบ หรือกรอกชื่อที่ต้องการติดตามและตั้งชื่ออ่านง่าย เมื่อเลือกหลายพอร์ต ชื่อจะมีชื่อระบบและพอร์ตนำหน้า เช่น ollama:11434/demo ให้ตรวจชื่ออีกครั้งหากเปลี่ยนจำนวนพอร์ต ใช้ตัวกรองเพื่อดูเฉพาะเครื่อง หรือค้นหาชื่อโมเดลได้เลย การตั้งชื่อไว้ล่วงหน้าจะแสดงว่ายังไม่พบจนกว่าเครื่องจะส่งข้อมูล การตั้งชื่อและการพักติดตามไม่เปลี่ยนสิทธิ์เลือกโมเดลของ Agent Team และไม่เริ่มหรือหยุดบริการ

แดชบอร์ดตรวจทุก 10 วินาที ถ้าไม่ได้รับข้อมูลครบ 60 วินาที สถานะจะกลายเป็นข้อมูลเก่า ตรวจบริการและการเชื่อมต่อก่อนสรุปว่าเครื่องดับ กราฟเก็บข้อมูลเครื่อง 60 จุดล่าสุดต่อเครื่อง ค่าของโมเดลเป็นค่าล่าสุด ปุ่มส่งออกบันทึกข้อมูลสังเกตใน JSON บนเครื่องผู้ใช้ ไฟล์อาจมีชื่อเครื่องและรหัส GPU จึงควรเก็บเป็นข้อมูลภายใน ระบบแจ้งเตือนเมื่อ RAM ดิสก์ หรือ VRAM ถึง 90% หรืออุณหภูมิ GPU ถึง 85°C เกณฑ์แสดงผลเหล่านี้ไม่ให้สิทธิ์จัดสรร GPU

กดที่งานล่าสุดเพื่อดูบันทึกการทำงานหรือเปิดงานเดิมใน IDE ตาม clients/README.md หากต้องการทดสอบเปรียบเทียบภาพ เลือกเมนูเปรียบเทียบภาพจำลอง ใช้ภาพสังเคราะห์เท่านั้นและกดโลโก้เพื่อกลับหน้าหลัก

## Source and isolation

The dashboard runs in the existing Agent Team React shell with same-origin session and CSRF protection. The original ModelVoyage paired workspace is mounted separately at /compare/ using the upstream core, UI, stylesheet and logo. The HTML adapts the Next workspace component. See docs/build/MODELVOYAGE.json for exact Git blobs. This private integration makes no public redistribution or licensing grant. The comparison workspace has no live inference connection. Host registration and aliases are persisted as PostgreSQL settings. Removing a host deletes its history and aliases. Disabling or rotating clears sample history. Only the owner session can administer the fleet. The host key permits only heartbeat delivery and is independent from runner and IDE credentials. Telemetry is self-reported and never used for admission. Up to 512 model records and 64 devices per heartbeat, 256 KiB maximum. Unsupported counters remain absent. There is no GPU allocator or model repository access in this UI.

คู่มือหน้าจอใหม่อยู่ที่ docs/DASHBOARD_TH.md กดรายละเอียดเซิร์ฟเวอร์เพื่อจัดการเครื่อง หรือกดแถวโมเดลเพื่อดูข้อมูลเพิ่มเติม
