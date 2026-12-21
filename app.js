'use strict';
const $=id=>document.getElementById(id);
const state={selection:'auto',units:1,overrides:{},results:[],current:null};
const fmt=(n,d=0)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:d,minimumFractionDigits:d}).format(n);
const money=n=>fmt(n)+' ₽';
const million=n=>fmt(n/1e6,2)+' млн ₽';
let updating=false;
const fields=['load','offShiftLoad','hours','gridPrice','gasPrice','extra','cascadeExtra','service','own','loss','availability','minimum','fixed'];
const configurationOptions = [...document.querySelectorAll('input[name="configuration"]')];
const selectedConfiguration = () => configurationOptions.find(option => option.checked).value;
const powerLabel = r => (r.units > 1 ? fmt(r.units) + ' × ' : '') + r.power;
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
  : 'Выбрана ГПУ '+ (state.units > 1 ? fmt(state.units) + ' × ' : '') + state.selection+' кВт. Цену можно уточнить ниже.';
}
function modelFields(r){updating=true;for(const [id,key]of [['price','price'],['pnr','pnr'],['specificGas','gas']])$(id).value=key==='gas'?Number(r.model[key].toFixed(6)):r.model[key];$('price-source').textContent=r.model.source+(state.overrides[overrideKey(r.model)]?' Есть ваши изменения.':'');updating=false;}
function fail(text){$('form-error').textContent=text;$('form-error').hidden=false;$('results').classList.add('pending');$('breakdown').hidden=true;$('compare-body').innerHTML='';$('download').disabled=true;$('print').disabled=true;}
function calculate(){
 state.current=null;
 syncConfiguration();
 const params=input();
 const shiftHours=GPU.scheduleHours(params.schedule,params.hours);
 const shiftMode= params.schedule!=='always' && !(shiftHours>=8760);
 $('hours-wrap').hidden=params.schedule!=='custom';
 $('off-shift-wrap').hidden=!shiftMode;
 $('load-label').textContent=shiftMode?'Нагрузка в смену':'Средняя нагрузка';
 if (!shiftMode) params.offShiftLoad = 0;
 const allowCascade=GPU.allowsCascade(params);
 $('cascade-extra-wrap').hidden=!allowCascade;
 if (!allowCascade) state.units=1;
 const bad=validate(params,allowCascade);
 if(bad){fail(bad.text);return;}
 $('hours-note').textContent=shiftMode
  ? fmt(shiftHours)+' ч в смену · '+fmt(8760-shiftHours)+' ч вне смены за год. '+
    (allowCascade?'Сравниваем одиночные ГПУ и каскады под нагрузку.':'Каскады рассчитываются для большой нагрузки или при потреблении вне смены.')
  : fmt(shiftHours)+' рабочих часов в год.'+
    (allowCascade?' Мощность каскада подбирается под нагрузку.':'');
 $('form-error').hidden=true;$('results').classList.remove('pending');$('breakdown').hidden=false;$('download').disabled=false;$('print').disabled=false;
 state.results=models().flatMap(model => GPU.compareModel(model,params,allowCascade,
  model.power===Number(state.selection)?state.units:1));
 const practicalLimit=GPU.practicalCascadeLimit(params);
 if(!state.results.length){
  fail('Для этой нагрузки и комплектации нет каскада в пределах '+fmt(practicalLimit)+' ГПУ. Выберите исполнение, доступное для более мощных модулей.');
  return;
 }
 const choice=GPU.recommend(state.results,params.horizon);
 const matching=state.results.filter(r=>r.power===Number(state.selection));
 const excludedSelection=state.selection!=='auto'&&!matching.length;
 if(excludedSelection)state.selection='auto';
 const r=state.selection==='auto'?choice.result:matching.find(r=>r.units===state.units)||GPU.recommend(matching,params.horizon).result;
 state.units=state.selection==='auto'?1:r.units;
 syncPower();
 state.current=r;modelFields(r);
 const effect=r.savings*params.horizon-r.investment;
 $('result-configuration').textContent=GPU.configurations[r.model.configuration]+(r.model.heatPrice?' · с утилизацией тепла':'');
 $('result-power').innerHTML=powerLabel(r)+' <span>кВт</span>';$('result-tag').textContent=state.selection==='auto'?'Автоподбор':'Ваш выбор';$('result-kicker').textContent=state.selection==='auto'?(choice.profitable?'РЕКОМЕНДУЕМАЯ МОЩНОСТЬ':'РАСЧЁТНЫЙ ВАРИАНТ'):'ВЫБРАННАЯ МОЩНОСТЬ';
 let text=state.selection==='auto'?(choice.profitable?'Наибольшая экономия за '+params.horizon+' лет после возврата первоначальных вложений.':r.savings>0?'За '+params.horizon+' лет ни один вариант не возвращает вложения. Показан вариант с наибольшим эффектом за этот период.':'При этих условиях ни один вариант не даёт положительной годовой экономии. ГПУ не рекомендуется.'):'Результат для выбранной мощности. Сравнение остальных вариантов приведено ниже.';
 if(state.selection==='auto'&&choice.fastest&&(choice.fastest.power!==r.power||choice.fastest.units!==r.units))text+=' Быстрее окупается ГПУ '+powerLabel(choice.fastest)+' кВт ('+fmt(choice.fastest.payback,2)+' г.), но выбранная даёт больший суммарный эффект.';
 $('effect-label').textContent='Эффект за '+params.horizon+' лет после вложений';$('period-effect').textContent=million(effect);$('period-effect').classList.toggle('unprofitable',effect<=0);$('effect-header').textContent='Эффект за '+params.horizon+' лет, млн ₽';
 if(excludedSelection)text+=' Выбранный типоразмер требует слишком много модулей. Показан автоподбор.';
 if(practicalLimit!==null)text+=' В сравнении каскады до '+fmt(practicalLimit)+' ГПУ, способные покрыть пик при полной доступности.';
 if(r.units>1)text+=' Установленная мощность — '+fmt(r.units*r.power)+' кВт.';
 if(r.units>1&&r.grid>0)text+=' Сеть покрывает '+fmt((1-r.coverage)*100,1)+'% потребности в электроэнергии.';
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
$('calculator').addEventListener('input',e=>{if(updating||['file','radio','checkbox'].includes(e.target.type))return;if(['price','pnr','specificGas'].includes(e.target.id)){if(!state.current)return;const power=state.current.power;const variant=overrideKey(state.current.model);const key={price:'price',pnr:'pnr',specificGas:'gas'}[e.target.id];if(e.target.value.trim()===''||!e.target.checkValidity()){fail('Проверьте стоимость и удельный расход газа в дополнительных параметрах.');return;}state.overrides[variant]={...(state.overrides[variant]||{}),[key]:Number(e.target.value)};
 if(state.selection==='auto'){state.selection=String(power);state.units=state.current.units;}}
 calculate();});
$('calculator').addEventListener('change',e=>{if(e.target.name==='configuration'||['schedule','horizon','recoverHeat'].includes(e.target.id))calculate();});
$('calculator').addEventListener('submit',e=>{e.preventDefault();calculate();if(!$('form-error').hidden)$('form-error').scrollIntoView({behavior:'smooth',block:'center'});else if(innerWidth<721)$('results').scrollIntoView({behavior:'smooth',block:'start'});});
$('compare-body').addEventListener('click',e=>{const b=e.target.closest('[data-pick]');if(b){setPower(b.dataset.pick,Number(b.dataset.units));$('results').scrollIntoView({behavior:'smooth',block:'start'});}});
$('reset-model').onclick=()=>{if(state.current)delete state.overrides[overrideKey(state.current.model)];calculate();};
$('reset-all').onclick=()=>{$('calculator').reset();state.overrides={};setPower('auto');};
$('download').onclick=()=>{const r=state.current;if(!r)return;const v=input(),rows=[['ГЕНЛИ — расчёт экономики ГПУ',''],['Мощность одного модуля, кВт',r.power],['Число модулей',r.units],['Период сравнения, лет',v.horizon],['Эффект за период после вложений, руб.',r.savings*v.horizon-r.investment],['Критерий автоподбора','Максимум экономии за период за вычетом первоначальных вложений'],['Режим работы',$('schedule').selectedOptions[0].textContent],['Рабочие часы профиля',r.hours],['Средняя нагрузка в смену, кВт',v.load],['Нагрузка вне смены, кВт',r.offShiftHours?v.offShiftLoad:0],['Часы вне смены за год',r.offShiftHours],['Исполнение',GPU.configurations[r.model.configuration]],['Утилизация тепла',r.model.heatPrice?'Да':'Нет'],['Сетевой тариф, руб./кВт·ч',v.gridPrice],['Газ, руб./м³',v.gasPrice],['Оборудование, руб.',r.model.price*r.units],['ПНР, руб.',r.model.pnr*r.units],['Опция утилизации тепла, руб.',r.heatInvestment],['Другие вложения, руб.',v.extra],['Дополнительные вложения в каскад, руб.',r.units>1?v.cascadeExtra:0],['Итого вложения, руб.',r.investment],['Газ, м³/кВт·ч брутто',r.model.gas],['Сервис, руб./кВт·ч брутто',v.service],['Собственные нужды, %',v.own],['Потери, %',v.loss],['Доступность, %',v.availability],['Минимальная загрузка, %',v.minimum],['Выработка брутто, кВт·ч',r.gross],['Полезная выработка, кВт·ч',r.sold],['Покупка из сети, кВт·ч',r.grid],['Газ, м³/год',r.gasVolume],['Газ, руб./год',r.gasCost],['Сервис, руб./год',r.serviceCost],['Прочие расходы, руб./год',r.fixed],['Себестоимость, руб./кВт·ч',r.cost??'Нет выработки'],['Экономия на электроэнергии, руб./год',r.electricSavings],...(
 r.heatInvestment ? [['Тепловая энергия, % электрической выработки брутто',GPU.heatShare*100],['Оценка полезного тепла, руб./Гкал',GPU.heatValue],['Полезное тепло, Гкал/год',r.usefulHeat],['Экономия на тепле, руб./год',r.heatSavings]] : []
 ),['Общая экономия, руб./год',r.savings],['Окупаемость по электроэнергии, лет',r.electricPayback??'Не окупается'],['Общая окупаемость, лет',r.payback??'Не окупается'],['Источник',r.model.source],['Примечание','Предварительный расчёт. Финансирование, индексация и вычет НДС отдельно не моделируются. Строительство и доставка до объекта учитываются в других вложениях. Тепловой эффект оценивается пропорционально выработке брутто.'],[],['Сравнение вариантов'],['Мощность модуля, кВт','Число модулей','Вложения, руб.','Полезная выработка, кВт·ч','Экономия на электроэнергии, руб./год','Экономия на тепле, руб./год','Общая экономия, руб./год','Окупаемость, лет','Эффект за период, руб.'],...state.results.map(a=>[a.power,a.units,a.investment,a.sold,a.electricSavings,a.heatSavings,a.savings,a.payback??'Не окупается',a.savings*v.horizon-a.investment])];const cell=x=>'"'+String(typeof x==='number'?Math.round(x*1e6)/1e6:x).replaceAll('"','""')+'"';downloadFile('GENLI_GPU_'+r.units+'x'+r.power+'kW_'+r.model.configuration+'_calculation.csv',rows.map(row=>row.map(cell).join(';')).join('\r\n'));};
$('print').onclick=()=>window.print();calculate();


const leadEndpoint=location.origin==='https://anton-pevitsyn.github.io'
 ? 'https://genli-gpu-calculator-production.up.railway.app/api/leads'
 : './api/leads';
const leadForm=$('lead-form');
const leadStatus=$('lead-status');
const leadButton=$('lead-submit');
let pendingLead;
leadForm.addEventListener('submit',async event=>{
 event.preventDefault();
 if(leadButton.disabled)return;
 const contact=Object.fromEntries(new FormData(leadForm));
 const result=state.current;
 const settings=input();
 const calculation=result?{
  load:settings.load,offShiftLoad:result.offShiftHours>0?settings.offShiftLoad:0,
  gridPrice:settings.gridPrice,gasPrice:settings.gasPrice,horizon:settings.horizon,
  schedule:settings.schedule,configuration:result.model.configuration,
  modulePower:result.power,units:result.units,heat:result.heatInvestment>0,
  investment:result.investment,annualSavings:result.savings,payback:result.payback
 }:null;
 const payload=JSON.stringify({...contact,calculation});
 if(pendingLead?.payload!==payload)pendingLead={payload,id:crypto.randomUUID()};
 leadButton.disabled=true;
 leadStatus.hidden=false;
 leadStatus.classList.remove('lead-error');
 leadStatus.textContent='Отправляем заявку…';
 try{
  const response=await fetch(leadEndpoint,{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({...contact,calculation,id:pendingLead.id}),signal:AbortSignal.timeout(12000)
  });
  const reply=await response.json();
  if(!response.ok||reply.accepted!==true)throw Error(reply.error||'Не удалось отправить заявку.');
  leadStatus.textContent='Заявка принята. Менеджер «ГенЛи» свяжется с вами.';
  leadForm.reset();
  pendingLead=undefined;
 }catch(error){
  leadStatus.classList.add('lead-error');
  leadStatus.textContent=error instanceof SyntaxError||error instanceof TypeError||error.name==='TimeoutError'
   ?'Не удалось отправить заявку. Попробуйте ещё раз или напишите на anton.p@genlee.tech.'
   :error.message;
 }finally{leadButton.disabled=false;}
});

// Telegram loads its bridge only for the Mini App entry URL.
if (new URLSearchParams(location.search).get('platform') === 'telegram') {
 const bridge = document.createElement('script');
 bridge.src = 'https://telegram.org/js/telegram-web-app.js';
 bridge.addEventListener('load', () => {
  const app = window.Telegram?.WebApp;
  if (!app) return;
  app.ready();
  app.expand();
 });
 document.head.append(bridge);
}
