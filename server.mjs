import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import GPU from './engine.js';

const railway = Boolean(process.env.RAILWAY_ENVIRONMENT_ID);
const host = railway ? '0.0.0.0' : '127.0.0.1';
const port = Number(process.env.PORT || process.env.GENLI_PORT || 8787);
const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
const origin = new URL(process.env.GENLI_PUBLIC_ORIGIN ||
 (railwayDomain ? 'https://' + railwayDomain : 'http://127.0.0.1:' + port)).origin;
const apiKey = process.env.OPENAI_API_KEY;
const model = process.env.GENLI_OPENAI_MODEL || 'gpt-5.4-mini';
const sourceLimit = 10 * 1024 * 1024;
const requestLimit = 30 * 1024 * 1024 + 128 * 1024;
const maxFiles = 12;
const maxJobs = 2;
const jobs = new Map();
const recentStarts = [];
const jobLifetime = 30 * 60 * 1000;
const formats = {
 pdf: 'application/pdf',
 xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 xml: 'application/xml'
};
const files = new Map([
 ['/', ['index.html','text/html']], ['/index.html', ['index.html','text/html']],
 ['/engine.js', ['engine.js','text/javascript']], ['/app.js', ['app.js','text/javascript']],
 ['/style.css', ['style.css','text/css']], ['/logo.png', ['logo.png','image/png']]
]);
let activeJobs = 0;

function json(res, status, value) {
 res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
 res.end(JSON.stringify(value));
}

async function openAI(path, options = {}, timeout = 300000) {
 const response = await fetch('https://api.openai.com/v1' + path, {
  ...options,
  headers:{Authorization:'Bearer ' + apiKey,...options.headers},
  signal:AbortSignal.timeout(timeout)
 });
 if (!response.ok) {
  console.error('OpenAI API: HTTP ' + response.status, response.headers.get('x-request-id') || '');
  if (response.status === 401 || response.status === 403) throw Error('Проверьте доступ серверного ключа к OpenAI API и выбранной модели.');
  if (response.status === 429) throw Error('OpenAI API временно недоступен из-за лимита запросов или баланса проекта.');
  throw Error('OpenAI API не обработал запрос. Попробуйте позже.');
 }
 return response;
}

function checkCsv(csv) {
 if (csv.length > 1024 * 1024) throw Error('Размер обработанного профиля превышает 1 МБ.');
 const [header,...rows] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
 const delimiter = header.includes(';') ? ';' : header.includes('\t') ? '\t' : ',';
 const separator = header.indexOf(delimiter);
 const timeColumn = header.slice(0,separator).replace(/["'\s_.-]/g,'').toLowerCase();
 const loadColumn = header.slice(separator+1).replace(/["'\s_.(),-]/g,'').toLowerCase();
 if (separator<0||!['timestamp','datetime','date','дата','датавремя','датаивремя','час','time'].includes(timeColumn)
  ||!['powerkw','loadkw','kw','activepowerkw','мощностьквт','нагрузкаквт','квт','активнаямощностьквт','потреблениеквт'].includes(loadColumn)){
  throw Error('Обработанный профиль должен содержать время и активную мощность в кВт.');
 }
 const normalized = rows.map((line,index)=>{
  const split=line.indexOf(delimiter);
  const date=line.slice(0,split).trim().replace(/^"|"$/g,'');
  const power=line.slice(split+1).trim().replace(/^"|"$/g,'').replace(',','.');
  const match=/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):00(?::00(?:\.0+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(date);
  if(split<0||!match||!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(power)){
   throw Error('Неверная дата или нагрузка в строке '+(index+2)+' обработанного профиля.');
  }
  const clock=match[1]+'T'+match[2]+':00';
  const localStamp=Date.parse(clock+'Z');
  const stamp=Date.parse(clock+(match[3]||'Z'));
  if(!Number.isFinite(stamp)||!Number.isFinite(localStamp)||new Date(localStamp).toISOString().slice(0,16)!==clock){
   throw Error('Неверная дата в строке '+(index+2)+' обработанного профиля.');
  }
  return new Date(stamp).toISOString().slice(0,16).replace('T',' ')+';'+Number(power);
 });
 return GPU.parseCSV('Дата;Мощность, кВт\n'+normalized.join('\n'));
}

async function uploadSource(file,index) {
 const form = new FormData();
 form.append('purpose','user_data');
 form.append('expires_after[anchor]','created_at');
 form.append('expires_after[seconds]','3600');
 form.append('file',new Blob([file.blob],{type:formats[file.extension]}),
  'hourly-source-'+(index+1)+'.'+file.extension);
 const response = await openAI('/files',{method:'POST',body:form},30000);
 const {id} = await response.json();
 if (typeof id !== 'string' || !id) throw Error('OpenAI не подтвердил загрузку исходного файла.');
 return {id,extension:file.extension};
}
async function extractProfile(sources) {
 let containerId;
 const uploaded = [];
 try {
  const transfers = await Promise.allSettled(sources.map(uploadSource));
  for (const transfer of transfers) {
   if (transfer.status === 'fulfilled') uploaded.push(transfer.value);
  }
  const rejected = transfers.find(transfer=>transfer.status==='rejected');
  if (rejected) throw rejected.reason;

  const response = await openAI('/responses', {
   method:'POST',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({
    model,store:false,
    tools:[{type:'code_interpreter',container:{type:'auto',file_ids:uploaded.map(file=>file.id)}}],
    tool_choice:'required',
    instructions:GPU.profileImportInstructions,
    input:[{role:'user',content:[
     {type:'input_text',text:'Проверь все приложенные к Python файлы. Если профиль пригоден, создай genli_hourly_profile.csv, дай ссылку и краткое описание. Если нет, укажи причину на русском.'},
     ...uploaded.filter(file=>file.extension==='pdf').map(file=>({type:'input_file',file_id:file.id}))
    ]}]
   })
  });
  const result = await response.json();
  containerId = result.output?.find(item=>item.type==='code_interpreter_call')?.container_id;
  if (result.status !== 'completed') throw Error('Обработка профиля не завершилась. Попробуйте позже.');
  const messages = (result.output || []).flatMap(item=>item.type==='message'?item.content:[]);
  const summary = messages.filter(item=>item.type==='output_text').map(item=>item.text)
   .join('\n').replace(/\[([^\]]+)\]\(sandbox:[^)]*\)/g,'$1').slice(0,1600).trim();
  const output = messages.flatMap(item=>item.annotations||[])
   .find(item=>item.type==='container_file_citation'&&item.filename?.split('/').pop()==='genli_hourly_profile.csv');
  if (!output) throw Error(summary || 'Не удалось получить однозначный почасовой профиль.');
  containerId = output.container_id;
  const path = '/containers/'+encodeURIComponent(containerId)+'/files/'+encodeURIComponent(output.file_id)+'/content';
  const csv = await (await openAI(path,{},30000)).text();
  return {profile:checkCsv(csv),summary};
 } finally {
  const paths = uploaded.map(file=>'/files/'+encodeURIComponent(file.id));
  if (containerId) paths.push('/containers/'+encodeURIComponent(containerId));
  await Promise.allSettled(paths.map(path=>openAI(path,{method:'DELETE'},5000)));
 }
}

function readSettings(raw) {
 let settings;
 try {settings=JSON.parse(raw);} catch {throw Error('Не удалось прочитать параметры расчёта.');}
 if (!settings || !Object.hasOwn(GPU.configurations,settings.configuration)
  || typeof settings.recoverHeat!=='boolean'||(settings.recoverHeat&&settings.configuration==='canopy')
  || ![3,5,7,10].includes(settings.horizon)) throw Error('Проверьте исполнение, опции и период сравнения.');
 const limits = {gridPrice:[0,1000],gasPrice:[0,1000],extra:[0,1e9],service:[0,100],
  own:[0,30],loss:[0,30],availability:[0,100],minimum:[1,100],fixed:[0,1e8]};
 for (const [field,[min,max]] of Object.entries(limits)) {
  if (!Number.isFinite(settings[field])||settings[field]<min||settings[field]>max) {
   throw Error('Проверьте тарифы и дополнительные параметры расчёта.');
  }
 }
 return settings;
}

async function readCalculation(req, contentType) {
 const chunks=[];
 let received=0;
 for await (const chunk of req) {
  received+=chunk.length;
  if(received>requestLimit)throw Error('Превышен допустимый размер загрузки.');
  chunks.push(chunk);
 }
 let data;
 try {
  data=await new Response(Buffer.concat(chunks,received),{headers:{'Content-Type':contentType}}).formData();
 }catch{throw Error('Не удалось прочитать приложенные файлы.');}
 const settings=readSettings(data.get('settings'));
 const blobs=data.getAll('files');
 let total=0;
 if (!blobs.length||blobs.length>maxFiles) throw Error('Приложите от 1 до 12 файлов.');
 const sources=blobs.map(blob=>{
  const extension=blob.name?.toLowerCase().split('.').pop();
  if (!Object.hasOwn(formats,extension)||!blob.size||blob.size>sourceLimit) {
   throw Error('Поддерживаются PDF, XLSX и XML размером до 10 МБ на файл.');
  }
  total+=blob.size;
  return {blob,extension};
 });
 if (total>30*1024*1024)throw Error('Общий размер файлов превышает 30 МБ.');
 return {settings,sources};
}

async function completeJob(job,settings,sources) {
 try {
  const {profile,summary}=await extractProfile(sources);
  const results=GPU.catalog.map(model=>GPU.configure(model,settings.configuration,settings.recoverHeat))
   .filter(Boolean).map(model=>GPU.evaluate(model,settings,profile));
  job.result={status:'completed',profile,summary,results,recommendation:GPU.recommend(results,settings.horizon)};
 } catch (error) {
  job.result={status:'failed',error:error.name==='TimeoutError'?'Обработка не завершилась вовремя. Попробуйте позже.':error.message};
 } finally {
  job.expires=Date.now()+jobLifetime;
  activeJobs--;
 }
}
function pruneJobs(now) {
 for (const [id,job] of jobs) if (job.expires<=now) jobs.delete(id);
 while (recentStarts.length&&recentStarts[0]<=now-3600000) recentStarts.shift();
}
setInterval(()=>pruneJobs(Date.now()),60000).unref();

const server = createServer(async (req,res)=>{
 if(req.method==='GET'&&req.url==='/healthz'){
  json(res,200,{status:'ok'});
  return;
 }
 if (req.headers.host !== new URL(origin).host) {
  json(res,403,{error:'Откройте калькулятор по адресу '+origin+'.'});
  return;
 }
 const path = new URL(req.url,origin).pathname;
 if (path === '/api/calculations'&&req.method==='GET'){
  json(res,200,{available:Boolean(apiKey)});
  return;
 }
 const statusPath=/^\/api\/calculations\/([a-f0-9]{48})$/.exec(path);
 if (statusPath&&req.method==='GET') {
  pruneJobs(Date.now());
  const job=jobs.get(statusPath[1]);
  if(!job){json(res,404,{error:'Расчёт недоступен. Отправьте файлы повторно.'});return;}
  json(res,200,job.result);
  return;
 }
 if (path==='/api/calculations'&&req.method==='POST') {
  if(req.headers.origin!==origin){json(res,403,{error:'Отправьте файлы со страницы калькулятора.'});return;}
  if(!apiKey){json(res,503,{error:'Сервис обработки файлов сейчас недоступен.'});return;}
  const now=Date.now();
  pruneJobs(now);
  if(activeJobs>=maxJobs||recentStarts.length>=60){
   json(res,429,{error:'Сервис занят. Повторите отправку немного позже.'});return;
  }
  const contentType=req.headers['content-type']||'';
  if(!contentType.startsWith('multipart/form-data;')){
   json(res,415,{error:'Используйте форму загрузки калькулятора.'});return;
  }
  const length=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(length)||length<1||length>requestLimit){
   json(res,413,{error:'Общий размер файлов не должен превышать 30 МБ.'});return;
  }
  activeJobs++;
  try {
   const {settings,sources}=await readCalculation(req,contentType);
   const id=randomBytes(24).toString('hex');
   const job={result:{status:'processing'},expires:Infinity};
   jobs.set(id,job);
   recentStarts.push(Date.now());
   json(res,202,{id});
   void completeJob(job,settings,sources);
  }catch(error){
   activeJobs--;
   if(!res.destroyed)json(res,422,{error:error.message});
  }
  return;
 }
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
server.listen(port,host,()=>console.log('ГЕНЛИ: '+origin+(apiKey?' · импорт XLSX/XML включён':' · доступен импорт CSV')));
