import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,link,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const railway=Boolean(process.env.RAILWAY_ENVIRONMENT_ID);
const host=railway?'0.0.0.0':'127.0.0.1';
const port=Number(process.env.PORT||process.env.GENLI_PORT||8787);
const railwayDomain=process.env.RAILWAY_PUBLIC_DOMAIN;
const origin=new URL(process.env.GENLI_PUBLIC_ORIGIN||(railwayDomain?'https://'+railwayDomain:'http://127.0.0.1:'+port)).origin;
const pagesOrigin='https://anton-pevitsyn.github.io';
const storage=process.env.RAILWAY_VOLUME_MOUNT_PATH||(!railway&&process.env.GENLI_LEADS_DIR);
const leadDirectory=storage&&join(storage,'leads');
const files=new Map([
 ['/', ['index.html','text/html']], ['/index.html', ['index.html','text/html']],
 ['/engine.js', ['engine.js','text/javascript']], ['/app.js', ['app.js','text/javascript']],
 ['/style.css', ['style.css','text/css']], ['/logo.png', ['logo.png','image/png']]
]);
const lastRequests=new Map();

function json(res,status,body){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 res.end(JSON.stringify(body));
}
function text(value,limit){
 return typeof value==='string'?value.trim().slice(0,limit):'';
}
function number(value){
 return Number.isFinite(value)?value:null;
}
function makeLead(data){
 const id=text(data.id,36);
 const email=text(data.email,254);
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
   ||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
  throw Error('Укажите действующий адрес электронной почты.');
 }
 const c=data.calculation;
 return {id,createdAt:new Date().toISOString(),email,name:text(data.name,100),company:text(data.company,150),
  phone:text(data.phone,40),calculation:c&&typeof c==='object'?{
   load:number(c.load),offShiftLoad:number(c.offShiftLoad),gridPrice:number(c.gridPrice),gasPrice:number(c.gasPrice),
   horizon:number(c.horizon),schedule:text(c.schedule,30),configuration:text(c.configuration,30),modulePower:number(c.modulePower),
   units:number(c.units),heat:c.heat===true,investment:number(c.investment),annualSavings:number(c.annualSavings),payback:number(c.payback)
  }:null};
}
async function storeLead(lead){
 await mkdir(leadDirectory,{recursive:true,mode:0o700});
 const target=join(leadDirectory,lead.id+'.json');
 const temp=join(leadDirectory,'.'+randomUUID()+'.tmp');
 await writeFile(temp,JSON.stringify(lead)+'\n',{mode:0o600,flag:'wx'});
 try{
  try{await link(temp,target);}
  catch(error){if(error.code!=='EEXIST')throw error;}
 }finally{await unlink(temp);}
}
function acceptRate(req){
 const ip=req.socket.remoteAddress;
 const now=Date.now();
 for(const [key,entry] of lastRequests)if(entry.until<=now)lastRequests.delete(key);
 const entry=lastRequests.get(ip);
 if(entry?.count>=30)return false;
 if(entry)entry.count++;
 else lastRequests.set(ip,{count:1,until:now+600000});
 return true;
}
async function receiveLead(req,res){
 const requestOrigin=req.headers.origin;
 if(requestOrigin!==origin&&requestOrigin!==pagesOrigin){
  json(res,403,{error:'Отправьте заявку со страницы калькулятора.'});return;
 }
 if(requestOrigin===pagesOrigin){
  res.setHeader('Access-Control-Allow-Origin',pagesOrigin);
  res.setHeader('Vary','Origin');
  if(req.method==='OPTIONS'){
   res.writeHead(204,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type'});
   res.end();
   return;
  }
 }
 if(req.method!=='POST'){
  json(res,405,{error:'Отправьте заявку со страницы калькулятора.'});return;
 }
 if(!leadDirectory){
  json(res,503,{error:'Приём заявок временно недоступен. Напишите на anton.p@genlee.tech.'});return;
 }
 const length=Number(req.headers['content-length']);
 if(!req.headers['content-type']?.startsWith('application/json')||!Number.isSafeInteger(length)||length<1||length>8192){
  json(res,400,{error:'Проверьте поля заявки и попробуйте ещё раз.'});return;
 }
 if(!acceptRate(req)){
  json(res,429,{error:'Слишком много попыток. Попробуйте чуть позже.'});return;
 }
 let lead;
 try{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(data.website){json(res,400,{error:'Проверьте поля заявки.'});return;}
  lead=makeLead(data);
 }catch{
  json(res,400,{error:'Укажите действующий адрес электронной почты.'});return;
 }
 try{
  await storeLead(lead);
  json(res,201,{accepted:true});
 }catch(error){
  console.error('Lead storage failed:',error.code||error.name);
  json(res,503,{error:'Заявку не удалось сохранить. Попробуйте ещё раз или напишите на anton.p@genlee.tech.'});
 }
}

const server=createServer(async(req,res)=>{
 if(req.method==='GET'&&req.url==='/healthz'){
  json(res,200,{status:'ok'});return;
 }
 if(req.headers.host!==new URL(origin).host){
  json(res,403,{error:'Откройте калькулятор по адресу '+origin+'.'});return;
 }
 const path=new URL(req.url,origin).pathname;
 if(path==='/api/leads'){await receiveLead(req,res);return;}
 const file=files.get(path);
 if(req.method!=='GET'||!file){json(res,404,{error:'Страница недоступна.'});return;}
 const [name,type]=file;
 try{
  const bytes=await readFile(new URL(name,import.meta.url));
  res.writeHead(200,{'Content-Type':type+(type.startsWith('text/')?'; charset=utf-8':''),
   'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
  res.end(bytes);
 }catch{json(res,404,{error:'Файл калькулятора недоступен.'});}
});
server.listen(port,host,()=>console.log('ГЕНЛИ: '+origin+(leadDirectory?' · приём заявок включён':' · хранилище заявок не подключено')));
