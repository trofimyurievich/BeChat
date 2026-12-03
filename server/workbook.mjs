import { request } from "node:http";

const socketPath=process.env.BECHAT_WORKBOOK_SOCKET;
const limit=16*1024*1024;
const caches=new Map(), pending=new Map();
let cachedBytes=0;
export const workbookExt=name=>/\.(xls|xlsx|xlsm|xlsb|xlt|xltx|xltm|ods|csv)$/i.exec(name||"")?.[1].toLowerCase();
function failure(http,message){
  return Object.assign(Error(message),{http});
}
async function convert(source, extension) {
  const contents=[];
  let length=0;
  for await (const chunk of Buffer.isBuffer(source)?[source]:source) {
    length+=chunk.length;
    if (length>limit)throw failure(413,"Книга слишком большая для предпросмотра");
    contents.push(chunk);
  }
  const bytes=Buffer.concat(contents,length);
  return new Promise((resolve,reject)=>{
    const req=request({
      socketPath,path:"/"+extension,method:"POST",
      headers:{"Content-Length":length},maxHeaderSize:32768,
      signal:AbortSignal.timeout(42000),
    },res=>{
      if (res.statusCode!==200 || res.headers["content-type"]!=="application/pdf") {
        res.resume();
        reject(failure(422,"Не удалось открыть книгу. Скачайте оригинал для просмотра."));
        return;
      }
      const parts=[];
      let total=0;
      res.on("data",chunk=>{
        total+=chunk.length;
        if(total>limit){res.destroy(failure(413,"Предпросмотр книги слишком большой"));return;}
        parts.push(chunk);
      });
      res.on("error",reject);
      res.on("end",()=>{
        const pdf=Buffer.concat(parts,total);
        if (pdf.subarray(0,5).toString()!=="%PDF-" || !/%%EOF\s*$/.test(pdf.subarray(-1024).toString("latin1"))) {
          reject(failure(422,"Получен неполный предпросмотр. Повторите попытку или скачайте оригинал."));
          return;
        }
        resolve({ pdf, sheets:String(res.headers["x-workbook-sheets"]||"") });
      });
    });
    req.on("error",()=>reject(failure(503,"Предпросмотр книги временно недоступен. Оригинал можно скачать.")));
    req.end(bytes);
  });
}
export async function workbookPreview(file, load){
  if(!socketPath)throw failure(503,"Просмотр таблиц пока не настроен");
  const extension=workbookExt(file.name);
  if(!extension)throw failure(422,"Этот файл не является книгой Excel");
  const cached=caches.get(file.id);
  if(cached){
    caches.delete(file.id);caches.set(file.id,cached);
    return cached;
  }
  if(pending.has(file.id))return pending.get(file.id);
  if(pending.size)throw failure(503,"Предпросмотр занят. Повторите через несколько секунд.");
  const job=load().then(source=>convert(source,extension)).then(result=>{
    while(cachedBytes+result.pdf.length>32*1024*1024 && caches.size) {
      const [old,preview]=caches.entries().next().value;
      cachedBytes-=preview.pdf.length;
      caches.delete(old);
    }
    cachedBytes+=result.pdf.length;
    caches.set(file.id,result);
    return result;
  }).finally(()=>pending.delete(file.id));
  pending.set(file.id,job);
  return job;
}
