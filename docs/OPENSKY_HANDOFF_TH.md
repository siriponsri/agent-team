# Opensky Desktop Companion สำหรับ AI Operations

## ลองใช้งานโดยไม่เปิด terminal

เข้า AI Operations ที่ลงชื่อเข้าใช้แล้ว เลือก **ค้นหาผลทดสอบ** หรือบุ๊กมาร์กหน้า `#receipts` ไว้ จากนั้นพิมพ์ “เปิด AI Operations แล้วพาไปดูงาน DR QA รอบล่าสุด” หรือ “DR QA” แล้วกด Enter เลือกงานจากวันที่และเวลา งานใหม่อยู่บนสุด หากชื่อซ้ำให้เลือกก่อนเสมอ อ่านคำสั่งทดสอบ จำนวนที่ผ่าน ชื่อข้อทดสอบที่ตรงกับแผน และไฟล์จาก diff บนหน้าผลเดียวกัน ถ้าเห็น **ยังยืนยันไม่ได้** ให้ค้นใหม่หรือตรวจหลักฐานในรายละเอียดงานเดิม ไม่ต้องส่งงานซ้ำ

ไฟล์ทดลอง **ModelVoyage-DR-QA-DEMO.html** เปิดด้วย Edge บน Windows ได้โดยดับเบิลคลิก ใช้เฉพาะ SYNTHETIC_DEMO ตัวอย่างใช้วันที่ 10 มกราคมสำหรับผล 3 จาก 3 และ 8 มกราคมสำหรับงานที่ไม่มีรายงาน ไม่มีการเชื่อมต่อกับระบบจริง

## ขอบเขต Opensky

เก็บ Opensky เป็นตัวเลือกเสริมสำหรับการนำทางบน Windows ผู้ใช้เปิดหน้าโดยตรงได้อยู่แล้ว ฟังก์ชันอ่านข้อความตัวอย่างเป็นการจับรูปแบบในช่องค้นหาของ AI Operations ไม่มีการส่งข้อความไปยังโมเดล และไม่มีการกดส่งใน T3

ตรวจเอกสารต้นทางที่ commit `6837280ccea1801b943fdadf2c86746fd06f6098` แล้ว [README](https://github.com/saadkamal/opensky/blob/6837280ccea1801b943fdadf2c86746fd06f6098/README.md) อธิบาย Windows x64, Ctrl+Space และคำสั่งพื้นฐานอย่าง `open browser` โดยข้ามโมเดล การเปิด URL เฉพาะและทำหลายขั้นตอนภาษาไทยบน Windows ยังไม่ได้ตรวจสด ห้ามถือว่าคำสั่งนี้ค้นงานหรือตรวจ receipt ได้เอง

สำหรับหน้าจอจำลองเท่านั้น เลือก Skip for now สำหรับคำสั่งพื้นฐาน หรือ Use text only เมื่อตั้งค่าโมเดลที่รองรับ ปิด Settings → Permissions → Listen automatically on launch และไม่เปิดไมโครโฟน ใช้เฉพาะหน้าจอหลักที่ไม่มีข้อมูลอื่น [SECURITY.md](https://github.com/saadkamal/opensky/blob/6837280ccea1801b943fdadf2c86746fd06f6098/SECURITY.md) ระบุว่าการพิมพ์ยังอาจส่งภาพหน้าจอไปยังผู้ให้บริการได้ ห้ามเลือกบริการภายนอกหรือโหมด Live ในการทดลองนี้ การควบคุมหน้าจอด้วยโมเดลต้องตรวจว่าเส้นทางทำงานภายในเครื่องทั้งหมด รองรับภาพและ tool calls และปิด cloud ตาม [docs/local.md](https://github.com/saadkamal/opensky/blob/6837280ccea1801b943fdadf2c86746fd06f6098/docs/local.md) หากไม่ครบให้ใช้บุ๊กมาร์กกับช่องค้นหาโดยตรง

## แผนและหลักฐาน

- ส่วนหลักใช้ AI Operations เดิม เพิ่มลิงก์ที่ `web/Voyage.tsx` และลงทะเบียน `#receipts` ใน `web/main.tsx` ร่วมกับ `#jobs/<id>` เดิม หน้าค้นหาอยู่ที่ `web/Receipts.tsx` และ `web/receipts.css` ไม่เพิ่ม dependency หรือแก้ระบบประมวลผล
- `web/receipt.ts` ใช้ session เดิมและ GET เท่านั้น อ่าน `/api/v1/jobs?limit=100&cursor=…` ตามหน้าจนจบ ค้นจาก goal และเรียง created_at ในเบราว์เซอร์ หากเกิน 50 หน้าให้หยุดโดยไม่คาดเดา อ่าน `/api/v1/jobs/{id}` ก่อนและหลังตรวจ อ่าน metadata ที่ `/api/v1/artifacts/{id}` และข้อมูลจาก `/api/v1/artifacts/{id}/content` เฉพาะรายงาน log และ diff จำกัดไฟล์ละ 4 MiB
- ตรวจ job, session, workspace, target, รอบ, เวลา, baseline, environment, คำสั่ง, นโยบาย, operation และ SHA-256 เทียบกับ snapshot ปัจจุบัน รายงานต้องอยู่ในช่วงของงานนั้น งานเก่าที่มีหลักฐานครบยังเปิดดูได้ หากรายงานขาดหรือไม่ตรงจะไม่แสดงผลผ่าน สถานะจบงานไม่ใช้แทนผลทดสอบ
- เส้นทางเดิมที่เกี่ยวข้องมี GET `/api/v1/jobs/{id}/operations` และ `/api/v1/jobs/{id}/artifacts` รวมทั้ง CLI `jobs`, `show`, `operations`, `artifacts`, `artifact` และ MCP `list_jobs`, `get_job`, `get_job_artifacts` ไม่ต้องเรียก CLI หรือ MCP จาก companion
- ทดสอบบน Windows Edge แบบ headless ด้วย `web/receipt-fixture.ts` และ `web/receipts.e2e.ts` ผ่าน 12/12 รอบ รวมปกติสองขนาด ชื่อซ้ำข้ามหน้า รายงานผิดงาน ทดสอบล้มเหลว revision เปลี่ยน operation ผิด รายงานหาย รอบเก่า เวลาเก่า metadata ผิดงาน และ log ถูกเปลี่ยน ตรวจ DOM ที่ความกว้าง 1920, 1366 และ 390 พิกเซล ไม่พบล้นแนวนอน ไม่เก็บหรือส่งภาพหน้าจอ fixture ใช้ testProof ของระบบกับข้อความสังเคราะห์ ไม่ได้รันงานจริง
- สร้างไฟล์ทดลองด้วย `web/receipt-demo.ts` ที่ใช้คอมโพเนนต์เดียวกันและปิดการเชื่อมต่อออก ทดสอบไฟล์บน Edge ทั้งสามขนาดโดยเลือกงานใหม่และงานที่ไม่มีหลักฐาน
- NOT_RUN สำหรับ stock Opensky บน Windows, คำสั่งไทยผ่านโมเดลภาพและ tool calls, งาน IDE/CLI จริง, ข้อมูล QML จริง และการตรวจหน้าตาด้วยสายตา ขั้นถัดไปทดสอบบนจอทดลองกับโมเดล local ที่มีอยู่และผ่านการตรวจแล้ว เสียงไทยแยกเป็นงานทดลองภายหลัง

## สำหรับผู้ดูแล

รันจากราก repo ที่ติดตั้ง dependencies ตาม lockfile ไว้แล้ว กำหนด CHROMIUM_PATH ให้ชี้ไปยัง Edge หากไม่ได้ใช้ Chromium ของ Playwright เลือกชื่อไฟล์ HTML ใหม่ทุกครั้งเพื่อไม่เขียนทับไฟล์เดิม

```sh
pnpm exec tsc --noEmit
pnpm exec vite build web
node web/receipts.e2e.ts
node web/receipt-demo.ts ModelVoyage-DR-QA-DEMO.html
```
