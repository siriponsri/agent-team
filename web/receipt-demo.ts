// Build a disconnected, self-contained copy of the existing read-only view.
import { build } from "vite";
import { fixture } from "./receipt-fixture.ts";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = process.argv[2];
assert(output?.endsWith(".html"));
const entry = resolve("web/receipt-demo-entry.tsx");
const result = await build({
  configFile: false,
  logLevel: "error",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "offline-entry",
      resolveId(id) {
        if (
          id === entry ||
          id.replaceAll("\\", "/") === entry.replaceAll("\\", "/")
        )
          return entry;
      },
      load(id) {
        if (id === entry)
          return [
            "import React from 'react'",
            "import {createRoot} from 'react-dom/client'",
            "import './theme.css'",
            "import './shell.css'",
            "import Receipts from './Receipts.tsx'",
            "createRoot(document.getElementById('root')).render(<Receipts/>)",
          ].join("\n");
      },
    },
  ],
  build: { write: false, lib: { entry, formats: ["es"] }, minify: true },
});
const bundle = Array.isArray(result) ? result[0] : result;
assert("output" in bundle);
const files = bundle.output;
const js = files.filter((f) => f.type === "chunk");
assert(js.length === 1);
const css = files
  .flatMap((f) =>
    f.type === "asset" && f.fileName.endsWith(".css") ? [f.source] : [],
  )
  .join("\n");
assert(css);
const data = JSON.stringify([...fixture("duplicate")]).replaceAll(
  "<",
  "\\u003c",
);
const html =
  '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'\">" +
  "<title>AI Operations SYNTHETIC_DEMO</title><style>" +
  css +
  'body{padding:1rem;overflow:auto;height:auto} #root{height:auto} a[href="#voyage"]{display:none} .intro{max-width:52rem;margin:0 auto 1rem}</style>' +
  '<body><div class="intro"><strong>AI Operations SYNTHETIC_DEMO</strong><p>ลองพิมพ์ “เปิด AI Operations แล้วพาไปดูงาน DR QA รอบล่าสุด” เลือกงานวันที่ 10 เพื่อดูผล หรือวันที่ 8 เพื่อดูกรณีหลักฐานหาย</p></div><div id="root"></div>' +
  '<script type="module">const demoData=new Map(' +
  data +
  ');window.fetch=async(url,init)=>{if(init?.method && init.method!=="GET")throw Error();const item=demoData.get(String(url).replace(/^\\/api\\/v1/,""));return new Response(typeof item==="string"?item:JSON.stringify(item??{}),{status:item?200:404})};\n' +
  js[0].code.replace(/<\/script/gi, "<\\/script") +
  "</script></body></html>";
await writeFile(output, html, { flag: "wx" });
