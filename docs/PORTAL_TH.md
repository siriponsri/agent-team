# คู่มือ AI Operations สำหรับทีม

## เริ่มใช้งาน

1. เปิดพอร์ทัลของทีมผ่านช่องทางส่วนตัว เลือกเข้าสู่ระบบ แล้วสมัครด้วยอีเมล รอผู้ดูแลเปิดบัญชี
2. เปิดภาพรวมเพื่อดูข้อมูลเซิร์ฟเวอร์และโมเดล หากข้อมูลขาดช่วงให้รอข้อมูลชุดใหม่ ห้ามใช้หน้าจอนี้ตัดสินสิทธิ์ GPU
3. เปิดบัญชีและ API Key ตั้งชื่อแยกตามอุปกรณ์ เลือกวันหมดอายุ คัดลอกเพียงครั้งเดียว เก็บในที่จัดเก็บข้อมูลลับของเครื่อง เมื่อเปลี่ยนเครื่องให้เพิกถอนคีย์เดิม
4. ใน T3 Code เปิดโปรเจกต์ที่ได้รับสิทธิ์ เรียกเครื่องมือ Agent Team เพื่อดูรายการงานเดิม ใน VS Code เปิด Command Palette แล้วเลือก “Agent Team: ตรวจการเชื่อมต่อ” เมื่อมีส่วนขยายและโปรไฟล์ MCP ที่ผู้ดูแลตั้งไว้แล้ว หากเห็นจำนวนงานเป็นศูนย์ แปลว่าได้รับคำตอบและไม่มีงานในหน้าดังกล่าว
5. คีย์จากพอร์ทัลอ่านได้เฉพาะโปรไฟล์ของตัวเองและภาพรวม การสั่งงานกับคลังโค้ดต้องมีสิทธิ์แยกสำหรับโปรเจกต์และ Local Runner

## ผู้ดูแล

เปิดใช้งานบัญชีแรกผ่านช่องทางส่วนตัวด้วยรหัสเริ่มต้นและรหัสเปิดใช้งานที่ได้รับแยกกัน เปลี่ยนรหัสผ่านก่อนเปิดเมนูผู้ดูแล การเปลี่ยนรหัสยกเลิกทุกเซสชันและคีย์ของบัญชีนั้น

อนุมัติสมาชิกตามอีเมลที่ตรวจสอบกับทีมแล้ว ผู้สมัครยังไม่ได้ยืนยันอีเมลอัตโนมัติ ตั้งช่วงเวลาไทยได้ข้ามเที่ยงคืน เวลาเริ่มรวมอยู่ในช่วง เวลาสิ้นสุดอยู่นอกช่วง หากเท่ากันให้ใช้ได้ทั้งวัน เริ่มที่ 500 คำขออ่าน IDE ต่อวัน นับรวมทุกคีย์ของสมาชิก รีเซ็ตเที่ยงคืน กำหนดเป็น 0 เพื่อพักใช้คีย์ การดู Dashboard ผ่านเว็บไม่ใช้โควตานี้ ปิดบัญชีเพื่อยกเลิกเซสชันและคีย์ทันที

ประวัติแสดงเหตุการณ์ล่าสุด 200 รายการของพอร์ทัล ไม่มีข้อความสั่งงานหรือค่าคีย์ นโยบายนี้แยกจากการจัดสรรโมเดลและโควตางาน coding

## Private deployment

Build with Node 24 using `node node_modules/vite/bin/vite.js build web --config web/vite.portal.ts`. Run `node portal/test.mjs` against a disposable embedded PostgreSQL instance. Serve the compiled portal from /app/mv/dist alongside server.mjs and schema.sql. Keep /run/mv/config.json outside the repository. Use an isolated PostgreSQL database with a non-superuser owner, a host-local Unix socket, an exact origin and independent adminHash and proofHash values. Use the exported hash function for adminHash and SHA-256 of a random 32-byte activation token for proofHash. Restrict initial access to a private loopback tunnel. No public ingress or shared owner tokens. Do not distribute an installer without verifying its origin and digest.

## ติดตั้งบน Windows

เปิดหน้าดาวน์โหลด กดดาวน์โหลดรุ่นนี้และตรวจ SHA-256 ก่อนเปิด install.exe หรือใช้คำสั่ง PowerShell ที่มีการตรวจ SHA-256 ในตัว ไฟล์รุ่นนี้ยังไม่มีลายเซ็น Authenticode

กรอกที่อยู่พอร์ทัล HTTPS ที่ได้รับจากทีม สำหรับผู้ดูแลที่เปิดอุโมงค์ SSH ส่วนตัวไว้แล้ว ใช้ http://127.0.0.1:18446 เท่านั้น จากนั้นวางคีย์ส่วนตัว กด Install แล้วตรวจการเชื่อมต่อ

- T3 Code เปิดการตั้งค่าผู้ให้บริการ Local ACP คัดลอกตำแหน่งโปรแกรมจากตัวติดตั้ง ใส่อาร์กิวเมนต์ acp แล้วพิมพ์ /status
- VS Code เลือกเพิ่ม MCP จากหน้าติดตั้ง เปิดรายการ MCP และเรียก team_status หรือ modelvoyage ในโปรเจกต์ที่เชื่อถือ
- ใช้คำสั่ง install.exe --cli remove เพื่อล้างค่ากับคีย์บนเครื่อง และเพิกถอนคีย์ที่พอร์ทัลด้วย
