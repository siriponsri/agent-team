/** Text-only projection. Keep session and authorization decisions in the adapter. */
export function explain(x:any,language:string,link:string){
 const tr=(th:string,en:string)=>language==='en'?en:th
 const states:Record<string,string>={
  queued:tr('รับงานเข้าคิวแล้ว','Queued'),
  running:tr('ทีมกำลังทำงาน','In progress'),
  completed:x.verdict?.result==='PASS'?tr('งานเสร็จและผ่านเกณฑ์ที่ตั้งไว้','Finished with passing checks'):tr('งานสิ้นสุดแล้ว โปรดตรวจผลก่อนใช้งาน','Finished. Review the evidence before use.'),
  failed:tr('งานไม่สำเร็จ เปิดผลทดสอบเพื่อดูสาเหตุ','Failed. Open the test results for details.'),
  cancelled:tr('ยกเลิกแล้ว','Cancelled'),
  cancelling:tr('กำลังรอยืนยันการหยุดงาน','Waiting for cancellation confirmation'),
  blocked_runner:tr('รอเครื่องเดิมกลับมาออนไลน์','Waiting for the original computer'),
  blocked_resource:tr('รอทรัพยากร โดยให้คิวตรวจภาพมาก่อน','Waiting for capacity. Screening QA takes priority.'),
  blocked_model:tr('รอโมเดลภายในพร้อมใช้งาน','Waiting for the local model'),
  reconciling:tr('กำลังตรวจผลเดิม กรุณาอย่าส่งซ้ำ','Checking the prior result. Do not resubmit.')
 }
 const label=Object.hasOwn(states,x.state)?states[x.state]:tr('เปิดหน้าติดตามเพื่อตรวจสถานะ','Check the job page for current status')
 const files=Array.isArray(x.artifacts)?x.artifacts.length:0
 return [label,tr('หลักฐานที่บันทึกไว้ '+files+' รายการ',files+' recorded artifacts'),tr('ดูงานและตรวจผล','Open job and review results')+' '+link,
 tr('พิมพ์ “ดูสถานะ” หรือ “ดูผลทดสอบ” ในห้องนี้ หากต้องการหยุดให้เปิดงานแล้วกดขอยกเลิก','Type “show status” or “show tests” here. To stop, open the job and request cancellation.')].join('\n\n')
}
