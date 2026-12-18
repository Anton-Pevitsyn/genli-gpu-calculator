'use strict';
const $=id=>document.getElementById(id);
const state={selection:'auto',units:1,mode:'simple',profile:null,fileName:'',overrides:{},results:[],current:null};
const fmt=(n,d=0)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:d,minimumFractionDigits:d}).format(n);
const money=n=>fmt(n)+' ₽';
const million=n=>fmt(n/1e6,2)+' млн ₽';
let updating=false;
const fields=['load','offShiftLoad','hours','gridPrice','gasPrice','extra','cascadeExtra','service','own','loss','availability','minimum','fixed'];
const configurationOptions = [...document.querySelectorAll('input[name="configuration"]')];
const selectedConfiguration = () => configurationOptions.find(option => option.checked).value;
const powerLabel = r => (r.units === 2 ? '2 × ' : '') + r.power;
const paybackLabel = years => years === null ? 'Не окупается' : fmt(years,2)+' г.';
function input() {
 const params = {schedule:$('schedule').value,horizon:Number($('horizon').value)};
 for (const id of fields) {
  const value = $(id).value.trim();
  params[id] = value === '' && id !== 'offShiftLoad' ? NaN : Number(value);
 }
 return params;
}
function validate(params, cascade) {
 for (const id of fields) {
  const el = $(id);
  if ((id==='hours' && params.schedule!=='custom')
   || (id==='load' && state.mode==='hourly')
   || (id==='offShiftLoad' && $('off-shift-wrap').hidden)
   || (id==='cascadeExtra' && !cascade)) continue;
  const n = params[id];
  if (el.validity?.badInput || !Number.isFinite(n) || n < Number(el.min) || n > Number(el.max)) {
   el.setAttribute('aria-invalid','true');
   return {id,text:'Проверьте поле «'+el.closest('.field').textContent.trim().split('\n')[0]+'»: допустимо от '+el.min+' до '+el.max+'.'};
  }
  el.removeAttribute('aria-invalid');
 }
 return null;
}
function overrideKey(model) {
 return model.power + ':' + model.configuration;
}
function models() {
 return GPU.catalog
  .map(model => GPU.configure(model, selectedConfiguration(), $('recoverHeat').checked))
  .filter(Boolean)
  .map(model => ({...model, ...state.overrides[overrideKey(model)]}));
}
function syncConfiguration() {
 const selected = GPU.catalog.find(model => String(model.power) === state.selection);
 for (const option of configurationOptions) option.disabled = Boolean(selected && !selected.options[option.value]);
 if (configurationOptions.some(option => option.checked && option.disabled)) {
  configurationOptions.find(option => option.value === 'frame').checked = true;
 }
 const configuration = selectedConfiguration();
 const heat = $('recoverHeat');
 heat.disabled = configuration === 'canopy' || Boolean(selected && !selected.recoveryPrice);
 if (heat.disabled) heat.checked = false;
 $('configuration-note').textContent = configuration === 'canopy'
  ? 'Шумозащитный кожух доступен для ГПУ 100 и 200 кВт.' : '';
 $('heat-note').textContent = heat.checked && !selected
  ? 'Автоподбор с утилизацией сравнивает мощности от 315 кВт. Тепло: 75% электрической выработки, 1 000 ₽/Гкал.'
  : heat.checked ? 'Тепло: 75% электрической выработки, 1 000 ₽ за Гкал.' : 'Опция доступна для мощностей от 315 кВт.';
}
function setPower(value, units = 1) {
 state.selection = value;
 state.units = units;
 calculate();
}
function syncPower() {
 document.querySelectorAll('[data-power]').forEach(button => {
  const active = button.dataset.power === state.selection && state.units === 1;
  button.classList.toggle('active',active);
  button.setAttribute('aria-pressed',String(active));
 });
 $('selection-hint').textContent = state.selection === 'auto'
  ? 'Подберём максимум экономии за выбранный период с учётом вложений.'
  : 'Выбрана ГПУ '+ (state.units === 2 ? '2 × ' : '') + state.selection+' кВт. Цену можно уточнить ниже.';
}
function modelFields(r){updating=true;for(const [id,key]of [['price','price'],['pnr','pnr'],['specificGas','gas']])$(id).value=key==='gas'?Number(r.model[key].toFixed(6)):r.model[key];$('price-source').textContent=r.model.source+(state.overrides[overrideKey(r.model)]?' Есть ваши изменения.':'');updating=false;}
function fail(text){$('form-error').textContent=text;$('form-error').hidden=false;$('results').classList.add('pending');$('breakdown').hidden=true;$('compare-body').innerHTML='';$('download').disabled=true;$('print').disabled=true;}
function calculate(serverResult){
 syncConfiguration();
 const params=input();
 const shiftHours=GPU.scheduleHours(params.schedule,params.hours);
 const simple=state.mode==='simple';
 $('calculate-manual').hidden=!simple;
 const shiftMode=simple && params.schedule!=='always' && !(shiftHours>=8760);
 $('hours-wrap').hidden=params.schedule!=='custom';
 $('off-shift-wrap').hidden=!shiftMode;
 $('load-label').textContent=shiftMode?'Нагрузка в смену':'Средняя нагрузка';
 if (!shiftMode) params.offShiftLoad = 0;
 const allowCascade=simple && GPU.allowsCascade(params);
 $('cascade-extra-wrap').hidden=!allowCascade;
 if (!allowCascade) state.units=1;
 syncPower();
 const bad=validate(params,allowCascade);
 if(bad){fail(bad.text);return;}
 $('hours-note').textContent=shiftMode
  ? fmt(shiftHours)+' ч в смену · '+fmt(8760-shiftHours)+' ч вне смены за год. '+
    (allowCascade?'Сравниваем одиночные ГПУ и каскады из двух модулей.':'Каскады появятся при ненулевой нагрузке вне смены.')
  : fmt(shiftHours)+' рабочих часов в год.';
 if(state.mode==='hourly'&&!state.profile){$('result-content').hidden=true;$('empty-result').hidden=false;$('breakdown').hidden=true;$('compare-body').innerHTML='';$('download').disabled=true;$('print').disabled=true;state.current=null;return;}
 $('form-error').hidden=true;$('results').classList.remove('pending');$('result-content').hidden=false;$('empty-result').hidden=true;$('breakdown').hidden=false;$('download').disabled=false;$('print').disabled=false;
 const profile=simple?null:state.profile;
 state.results=serverResult?.results||models().flatMap(model => allowCascade
  ? [GPU.evaluate(model,params,profile),GPU.evaluate(model,params,profile,2)]
  : [GPU.evaluate(model,params,profile)]);
 const choice=serverResult?.recommendation||GPU.recommend(state.results,params.horizon);
 const r=state.selection==='auto'?choice.result:state.results.find(r=>r.power===Number(state.selection)&&r.units===state.units);state.current=r;modelFields(r);
 const effect=r.savings*params.horizon-r.investment;
 $('result-configuration').textContent=GPU.configurations[r.model.configuration]+(r.model.heatPrice?' · с утилизацией тепла':'');
 $('result-power').innerHTML=powerLabel(r)+' <span>кВт</span>';$('result-tag').textContent=state.selection==='auto'?'Автоподбор':'Ваш выбор';$('result-kicker').textContent=state.selection==='auto'?(choice.profitable?'РЕКОМЕНДУЕМАЯ МОЩНОСТЬ':'РАСЧЁТНЫЙ ВАРИАНТ'):'ВЫБРАННАЯ МОЩНОСТЬ';
 let text=state.selection==='auto'?(choice.profitable?'Наибольшая экономия за '+params.horizon+' лет после возврата первоначальных вложений.':r.savings>0?'За '+params.horizon+' лет ни один вариант не возвращает вложения. Показан вариант с наибольшим эффектом за этот период.':'При этих условиях ни один вариант не даёт положительной годовой экономии. ГПУ не рекомендуется.'):'Результат для выбранной мощности. Сравнение остальных вариантов приведено ниже.';
 if(state.selection==='auto'&&choice.fastest&&(choice.fastest.power!==r.power||choice.fastest.units!==r.units))text+=' Быстрее окупается ГПУ '+powerLabel(choice.fastest)+' кВт ('+fmt(choice.fastest.payback,2)+' г.), но выбранная даёт больший суммарный эффект.';
 $('effect-label').textContent='Эффект за '+params.horizon+' лет после вложений';$('period-effect').textContent=million(effect);$('period-effect').classList.toggle('unprofitable',effect<=0);$('effect-header').textContent='Эффект за '+params.horizon+' лет, млн ₽';
 if(!r.sold)text+=' Нагрузка ниже минимальной рабочей мощности ГПУ или доступность равна нулю.';if(r.model.assumption)text+=' Расход газа для 200 кВт — предварительное допущение.';
 $('recommendation').textContent=text;$('savings').textContent=million(r.savings);$('savings').classList.toggle('unprofitable',r.savings<=0);$('unit-cost').textContent=r.cost===null?'Нет выработки':fmt(r.cost,2);$('payback').textContent=r.payback===null?'Не окупается':fmt(r.payback,2)+' г.';$('payback-detail').textContent=r.payback===null?'при заданных условиях':r.payback>50?'более 50 лет':fmt(r.payback*12,1)+' мес.';$('investment').textContent=million(r.investment);
 $('energy').textContent=fmt(r.sold);$('coverage').textContent=fmt(r.coverage*100,1)+'%';$('utilization').textContent=fmt(r.utilization*100,1)+'%';$('runtime').textContent=fmt(r.run);$('avoided').textContent=money(r.avoided);$('gas-cost').textContent=money(r.gasCost);$('service-cost').textContent=money(r.serviceCost);$('fixed-cost').textContent=money(r.fixed);
 $('equipment-cost').textContent=money(r.model.price*r.units);
 $('pnr-cost').textContent=money(r.model.pnr*r.units);
 $('electric-savings').textContent=money(r.electricSavings);
 $('heat-capex').textContent=money(r.heatInvestment);
 $('useful-heat').textContent=fmt(r.usefulHeat,1)+' Гкал';
 $('heat-savings').textContent=money(r.heatSavings);
 for(const id of ['heat-capex-row','useful-heat-row','heat-savings-row','compare-heat-header']) $(id).hidden=!r.model.heatPrice;
 renderChart('chart',r.electricInvestment,r.electricSavings,r.electricPayback,params.horizon);
 $('chart-electric-note').textContent=paybackLabel(r.electricPayback);
 $('heat-chart').hidden=!r.heatInvestment;
 if (r.heatInvestment) {
  renderChart('chart-heat',r.investment,r.savings,r.payback,params.horizon);
  $('chart-heat-note').textContent=paybackLabel(r.payback);
 }
 $('compare-body').innerHTML=state.results.map(a=>`<tr class="${a.power===r.power&&a.units===r.units?'selected':''}"><td><button type="button" data-pick="${a.power}" data-units="${a.units}" aria-label="Выбрать ГПУ ${powerLabel(a)} кВт">${powerLabel(a)}${a.model.assumption?' *':''}</button></td><td>${fmt(a.investment/1e6,2)}</td><td>${fmt(a.coverage*100,0)}%</td><td>${a.cost===null?'—':fmt(a.cost,2)}</td><td>${fmt(a.electricSavings/1e6,2)}</td><td ${a.model.heatPrice?'':'hidden'}>${fmt(a.heatSavings/1e6,2)}</td><td>${fmt(a.savings/1e6,2)}</td><td>${a.payback===null?'Не окупается':fmt(a.payback,2)+' г.'}</td><td>${fmt((a.savings*params.horizon-a.investment)/1e6,2)}</td></tr>`).join('');
}
function renderChart(id,investment,savings,payback,years){const W=440,H=210,L=45,R=15,T=16,B=36;const vals=Array.from({length:years+1},(_,i)=>(-investment+savings*i)/1e6);const min=Math.min(...vals,0),max=Math.max(...vals,0);const range=max-min||1;const y=v=>T+(max-v)/range*(H-T-B),x=i=>L+i/years*(W-L-R);let grid='';for(let i=0;i<4;i++){const v=min+(max-min)*i/3;grid+=`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="#d5d7d1"/><text x="${L-8}" y="${y(v)+4}" text-anchor="end">${fmt(v,0)}</text>`;}const points=vals.map((v,i)=>`${x(i)},${y(v)}`).join(' ');const ticks=vals.map((v,i)=>`<text x="${x(i)}" y="${H-13}" text-anchor="middle">${i===0?'Старт':i+' г.'}</text>`).join('');const crossing=payback!==null&&payback<=years?`<circle cx="${x(payback)}" cy="${y(0)}" r="4.5" fill="#256246" stroke="#edece7" stroke-width="2"/>`:'';$(id).innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Накопленный денежный поток за ${years} лет. Вложения ${fmt(investment)} рублей. Ежегодная экономия ${fmt(savings)} рублей."><g font-family="Arial,sans-serif" font-size="11" fill="#6d7277">${grid}${ticks}<line x1="${L}" x2="${W-R}" y1="${y(0)}" y2="${y(0)}" stroke="#9aa096" stroke-dasharray="3 4"/><polyline points="${points}" stroke="#17191d" stroke-width="2.5" fill="none"/>${crossing}</g></svg>`;}
function downloadFile(name,content,type='text/csv;charset=utf-8'){const url=URL.createObjectURL(new Blob(['\uFEFF',content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
$('powers').addEventListener('click',e=>{const b=e.target.closest('[data-power]');if(b)setPower(b.dataset.power);});
$('modes').addEventListener('click',e=>{const b=e.target.closest('[data-mode]');if(!b)return;state.mode=b.dataset.mode;document.querySelectorAll('[data-mode]').forEach(a=>{a.classList.toggle('active',a===b);a.setAttribute('aria-pressed',String(a===b));});$('simple-fields').hidden=state.mode!=='simple';$('hourly-fields').hidden=state.mode!=='hourly';calculate();});
$('calculator').addEventListener('input',e=>{if(updating||['file','radio','checkbox'].includes(e.target.type))return;if(['price','pnr','specificGas'].includes(e.target.id)){if(!state.current)return;const power=state.current.power;const variant=overrideKey(state.current.model);const key={price:'price',pnr:'pnr',specificGas:'gas'}[e.target.id];if(e.target.value.trim()===''||!e.target.checkValidity()){fail('Проверьте стоимость и удельный расход газа в дополнительных параметрах.');return;}state.overrides[variant]={...(state.overrides[variant]||{}),[key]:Number(e.target.value)};
 if(state.selection==='auto'){state.selection=String(power);state.units=state.current.units;}}
 calculate();});
$('calculator').addEventListener('change',e=>{if(e.target.name==='configuration'||['schedule','horizon','recoverHeat'].includes(e.target.id))calculate();});
$('calculator').addEventListener('submit',e=>{e.preventDefault();if(state.mode==='hourly'){if(!analyseSource.disabled)void analyseSource.onclick();return;}calculate();if(!$('form-error').hidden)$('form-error').scrollIntoView({behavior:'smooth',block:'center'});else if(innerWidth<721)$('results').scrollIntoView({behavior:'smooth',block:'start'});});
$('compare-body').addEventListener('click',e=>{const b=e.target.closest('[data-pick]');if(b){setPower(b.dataset.pick,Number(b.dataset.units));$('results').scrollIntoView({behavior:'smooth',block:'start'});}});
let uploadVersion=0;
function profileStatus(text, error=false) {
 $('file-info').textContent=text;
 $('file-info').style.color=error?'#a02f2f':'';
}
function useProfile(profile, name, summary='', serverResult) {
 state.profile=profile;
 state.fileName=name;
 const sum=profile.reduce((a,b)=>a+b,0);
 profileStatus(name+' · '+fmt(profile.length)+' ч · средняя '+fmt(sum/profile.length,1)+' кВт · максимум '+fmt(profile.reduce((a,b)=>Math.max(a,b),0),1)+' кВт');
 $('profile-analysis').textContent=summary;
 $('profile-analysis').hidden=!summary;
 $('remove-file').hidden=false;
 calculate(serverResult);
}
function clearProfile() {
 uploadVersion++;
 state.profile=null;
 state.fileName='';
 $('csv-file').value='';
 $('source-file').value='';
 syncSourceButton();
 $('source-files').hidden=true;
 profileStatus('Файл пока не загружен');
 $('profile-analysis').hidden=true;
 $('remove-file').hidden=true;
}
function profileError(error) {
 profileStatus(error.message+(state.profile?' Сохранён прежний профиль: '+state.fileName+'.':''),true);
}
$('csv-file').addEventListener('change',async e=>{
 const file=e.target.files[0];
 if(!file)return;
 const version=++uploadVersion;
 try {
  if(file.size>5*1024*1024)throw Error('Максимальный размер CSV — 5 МБ.');
  const csv=await file.text();
  if(version===uploadVersion)useProfile(GPU.parseCSV(csv),file.name);
 }catch(error){if(version===uploadVersion)profileError(error);}
 finally{if(version===uploadVersion)e.target.value='';}
});
$('remove-file').onclick=()=>{clearProfile();calculate();};

const sourceFile=$('source-file');
const analyseSource=$('analyse-source');
let analysing=false;
const localCopy=location.protocol==='file:';
const unavailableMessage='Эта страница не подключена к серверу расчётов. Для отправки PDF, Excel или XML откройте опубликованную версию калькулятора.';
function syncSourceButton(){
 analyseSource.disabled=analysing;
}
sourceFile.addEventListener('change',()=>{
 const picked=[...sourceFile.files];
 $('source-files').textContent=picked.map(file=>file.name).join(', ');
 $('source-files').hidden=!picked.length;
 syncSourceButton();
});
function serverSettings(){
 const params=input();
 return {
  configuration:selectedConfiguration(),recoverHeat:$('recoverHeat').checked,
  horizon:params.horizon,gridPrice:params.gridPrice,gasPrice:params.gasPrice,
  service:params.service,own:params.own,loss:params.loss,availability:params.availability,
  minimum:params.minimum,extra:params.extra,fixed:params.fixed
 };
}
async function requestCalculation(path,options){
 const response=await fetch(path,{...options,signal:AbortSignal.timeout(20000),cache:'no-store'});
 if(!response.headers.get('content-type')?.includes('application/json')){
  throw Error(response.status===404||response.ok?unavailableMessage:'Сервер расчётов временно недоступен. Попробуйте позже.');
 }
 const data=await response.json();
 if(!response.ok)throw Error(data.error||'Не удалось выполнить расчёт.');
 return data;
}
analyseSource.onclick=async()=>{
 if(analysing)return;
 if(localCopy){profileError(Error(unavailableMessage));return;}
 if(!sourceFile.files.length){profileError(Error('Прикрепите почасовку в PDF, Excel (.xlsx) или XML.'));return;}
 const picked=[...sourceFile.files];
 if(picked.length>12||picked.some(file=>!file.size||file.size>10*1024*1024||!/[.](pdf|xlsx|xml)$/i.test(file.name))
  ||picked.reduce((total,file)=>total+file.size,0)>30*1024*1024){
  profileError(Error('Можно приложить до 12 файлов PDF, XLSX или XML. До 10 МБ на файл и до 30 МБ на расчёт.'));
  return;
 }
 const validation=validate(input(),false);
 if(validation){fail(validation.text);return;}
 const settings=JSON.stringify(serverSettings());
 const form=new FormData();
 for(const file of picked)form.append('files',file);
 form.append('settings',settings);
 const version=++uploadVersion;
 analysing=true;
 syncSourceButton();
 profileStatus('Отправляем почасовку…');
 $('remove-file').hidden=false;
 try{
  const {id}=await requestCalculation('./api/calculations',{method:'POST',body:form});
  if(!/^[a-f0-9]{48}$/.test(id))throw Error('Сервис не подтвердил приём расчёта.');
  if(version!==uploadVersion)return;
  profileStatus('Почасовка принята. Разбираем файлы и подбираем мощность…');
  const deadline=Date.now()+480000;
  while(version===uploadVersion&&Date.now()<deadline){
   await new Promise(resolve=>setTimeout(resolve,2000));
   if(version!==uploadVersion)return;
   const result=await requestCalculation('./api/calculations/'+id);
   if(version!==uploadVersion)return;
   if(result.status==='failed')throw Error(result.error);
   if(result.status!=='completed')continue;
   const useServerResult=settings===JSON.stringify(serverSettings());
   state.selection='auto';
   state.units=1;
   state.overrides={};
   useProfile(result.profile,picked.length===1?picked[0].name:'Объединённая почасовка · файлов: '+picked.length,result.summary,useServerResult?result:undefined);
   if(state.mode==='hourly')$('results').scrollIntoView({behavior:'smooth',block:'start'});
   return;
  }
  if(version===uploadVersion)throw Error('Расчёт не завершился вовремя. Повторите отправку позже.');
 }catch(error){
  if(version===uploadVersion){
   profileError(error.name==='TimeoutError'?Error('Сервис не ответил вовремя. Повторите отправку позже.'):error);
   $('remove-file').hidden=!state.profile;
  }
 }finally{
  analysing=false;
  syncSourceButton();
 }
};
if(localCopy){
 $('source-service').textContent=unavailableMessage;
}else if(location.protocol==='http:'||location.protocol==='https:'){
 requestCalculation('./api/calculations')
  .then(data=>{
   $('source-service').textContent=data.available===true
    ? 'Укажите тарифы ниже. Файлы передаются для автоматического разбора после отправки расчёта.'
    : 'Сервер работает, но автоматический разбор файлов пока не настроен.';
  })
  .catch(error=>{$('source-service').textContent=error instanceof TypeError?'Не удалось подключиться к серверу расчётов.':error.message;});
}
$('template').onclick=()=>{let content='Дата;Мощность, кВт\r\n';for(let i=0;i<8760;i++){const t=new Date(Date.UTC(2026,0,1,i));const h=t.getUTCHours();const load=h>=8&&h<20?250:90;content+=t.toISOString().slice(0,16).replace('T',' ')+';'+load+'\r\n';}downloadFile('GENLI_hourly_example_2026.csv',content);};
$('reset-model').onclick=()=>{if(state.current)delete state.overrides[overrideKey(state.current.model)];calculate();};
$('reset-all').onclick=()=>{$('calculator').reset();clearProfile();state.overrides={};state.mode='simple';$('simple-fields').hidden=false;$('hourly-fields').hidden=true;document.querySelectorAll('[data-mode]').forEach(b=>{const a=b.dataset.mode==='simple';b.classList.toggle('active',a);b.setAttribute('aria-pressed',String(a));});setPower('auto');};
$('download').onclick=()=>{const r=state.current;if(!r)return;const v=input(),rows=[['ГЕНЛИ — расчёт экономики ГПУ',''],['Мощность одного модуля, кВт',r.power],['Число модулей',r.units],['Период сравнения, лет',v.horizon],['Эффект за период после вложений, руб.',r.savings*v.horizon-r.investment],['Критерий автоподбора','Максимум экономии за период за вычетом первоначальных вложений'],['Тип профиля',state.mode==='hourly'?'Почасовой CSV':'Средняя нагрузка'],['Режим работы',state.mode==='hourly'?'Полный год из CSV':$('schedule').selectedOptions[0].textContent],['Рабочие часы профиля',r.hours],['Нагрузка в смену или средняя по CSV, кВт',state.mode==='hourly'?r.demand/r.hours:v.load],['Нагрузка вне смены, кВт',r.offShiftHours?v.offShiftLoad:0],['Часы вне смены за год',r.offShiftHours],['Исполнение',GPU.configurations[r.model.configuration]],['Утилизация тепла',r.model.heatPrice?'Да':'Нет'],['Сетевой тариф, руб./кВт·ч',v.gridPrice],['Газ, руб./м³',v.gasPrice],['Оборудование, руб.',r.model.price*r.units],['ПНР, руб.',r.model.pnr*r.units],['Опция утилизации тепла, руб.',r.heatInvestment],['Другие вложения, руб.',v.extra],['Дополнительные вложения в каскад, руб.',r.units===2?v.cascadeExtra:0],['Итого вложения, руб.',r.investment],['Газ, м³/кВт·ч брутто',r.model.gas],['Сервис, руб./кВт·ч брутто',v.service],['Собственные нужды, %',v.own],['Потери, %',v.loss],['Доступность, %',v.availability],['Минимальная загрузка, %',v.minimum],['Выработка брутто, кВт·ч',r.gross],['Полезная выработка, кВт·ч',r.sold],['Покупка из сети, кВт·ч',r.grid],['Газ, м³/год',r.gasVolume],['Газ, руб./год',r.gasCost],['Сервис, руб./год',r.serviceCost],['Прочие расходы, руб./год',r.fixed],['Себестоимость, руб./кВт·ч',r.cost??'Нет выработки'],['Экономия на электроэнергии, руб./год',r.electricSavings],...(
 r.heatInvestment ? [['Тепловая энергия, % электрической выработки брутто',GPU.heatShare*100],['Оценка полезного тепла, руб./Гкал',GPU.heatValue],['Полезное тепло, Гкал/год',r.usefulHeat],['Экономия на тепле, руб./год',r.heatSavings]] : []
 ),['Общая экономия, руб./год',r.savings],['Окупаемость по электроэнергии, лет',r.electricPayback??'Не окупается'],['Общая окупаемость, лет',r.payback??'Не окупается'],['Источник',r.model.source],['Примечание','Предварительный расчёт. Финансирование, индексация и вычет НДС отдельно не моделируются. Строительство и доставка до объекта учитываются в других вложениях. Тепловой эффект оценивается пропорционально выработке брутто.'],[],['Сравнение вариантов'],['Мощность модуля, кВт','Число модулей','Вложения, руб.','Полезная выработка, кВт·ч','Экономия на электроэнергии, руб./год','Экономия на тепле, руб./год','Общая экономия, руб./год','Окупаемость, лет','Эффект за период, руб.'],...state.results.map(a=>[a.power,a.units,a.investment,a.sold,a.electricSavings,a.heatSavings,a.savings,a.payback??'Не окупается',a.savings*v.horizon-a.investment])];const cell=x=>'"'+String(typeof x==='number'?Math.round(x*1e6)/1e6:x).replaceAll('"','""')+'"';downloadFile('GENLI_GPU_'+r.units+'x'+r.power+'kW_'+r.model.configuration+'_calculation.csv',rows.map(row=>row.map(cell).join(';')).join('\r\n'));};
$('print').onclick=()=>window.print();calculate();

