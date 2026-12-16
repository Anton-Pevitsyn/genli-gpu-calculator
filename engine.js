(function(root){
'use strict';
const catalog=[
 {power:100,price:5389975.37,pnr:250000,gas:0.38,source:'КП от 14.12.2026. ПНР 250 000 ₽ — допущение.',assumption:false},
 {power:200,price:8047709.52,pnr:250000,gas:0.32,source:'КП от 14.12.2026. ПНР 250 000 ₽ и газ 0,320 м³/кВт·ч — допущения.',assumption:true},
 {power:315,price:14568634,pnr:560000,gas:94/315,source:'Прайс ГЕНЛИ EXW 2026-2, контейнер и ПНР.',assumption:false},
 {power:500,price:29491065,pnr:1270000,gas:144/500,source:'Прайс ГЕНЛИ EXW 2026-2, контейнер и ПНР.',assumption:false},
 {power:700,price:37034945,pnr:1270000,gas:209/700,source:'Прайс ГЕНЛИ EXW 2026-2, контейнер и ПНР.',assumption:false},
 {power:1000,price:53108803,pnr:1270000,gas:298/1000,source:'Прайс ГЕНЛИ EXW 2026-2, контейнер и ПНР.',assumption:false}
];
function scheduleHours(key,custom){return {week8:52*5*8,week12:52*5*12,twotwo:365/2*12,day12:365*12,always:8760,custom:custom}[key]??0;}
function evaluate(model,input,profile){
 const net=(1-input.own/100)*(1-input.loss/100), availability=input.availability/100;
 const hours=profile?profile.length:scheduleHours(input.schedule,input.hours);
 const loads=profile||[input.load], weight=profile?1:hours;
 let gross=0,sold=0,demand=0,run=0;
 for(const load of loads){demand+=load*weight;const out=Math.min(model.power,load/net);if(out>=model.power*input.minimum/100 && out>0){gross+=out*weight*availability;sold+=out*net*weight*availability;run+=weight*availability;}}
 const gasVolume=gross*model.gas, gasCost=gasVolume*input.gasPrice,serviceCost=gross*input.service;
 const variable=gasCost+serviceCost, savings=sold*input.gridPrice-variable-input.fixed;
 const investment=model.price+model.pnr+input.extra;
 const cost=sold>0?(variable+input.fixed)/sold:null;
 return {power:model.power,model,investment,gross,sold,demand,run,hours,gasVolume,gasCost,serviceCost,fixed:input.fixed,savings,cost,payback:savings>0&&sold>0?investment/savings:null,coverage:demand>0?sold/demand:0,utilization:run>0?gross/(run*model.power):0,grid:Math.max(0,demand-sold),avoided:sold*input.gridPrice};
}
function parseCSV(text){
 text=text.replace(/^\uFEFF/,'').trim();if(!text)throw Error('Файл пуст.');
 const lines=text.split(/\r?\n/).filter(s=>s.trim());if(lines.length>8785)throw Error('В файле слишком много строк. Нужен один год: 8 760 или 8 784 часа.');
 const number=s=>{if(typeof s!=='string'||!s.trim())return NaN;return Number(s.replace(/\s/g,'').replace(',','.'));};
 const sample=lines.length>1?lines[1]:lines[0];
 const sep=sample.includes(';')?';':sample.includes('\t')?'\t':/^"?[-+]?\d+(?:,\d+)?"?$/.test(sample.trim())?null:sample.includes(',')?',':null;
 const split=s=>{if(!sep)return [s.trim().replace(/^"|"$/g,'')];const cells=[];let cur='',quoted=false;for(let i=0;i<s.length;i++){if(s[i]==='"'){if(quoted&&s[i+1]==='"'){cur+='"';i++;}else quoted=!quoted;}else if(s[i]===sep&&!quoted){cells.push(cur.trim());cur='';}else cur+=s[i];}cells.push(cur.trim());return cells;};
 let rows=lines.map(split),header=rows[0];
 const isHeader=!Number.isFinite(number(header[header.length-1]));
 let col=0;if(isHeader){col=header.findIndex(s=>/квт|kw|нагруз|мощност|power|load/i.test(s));if(col<0)col=header.length-1;rows=rows.slice(1);}else col=header.length-1;
 if(![8760,8784].includes(rows.length))throw Error('Нужны 8 760 строк (обычный год) или 8 784 (високосный), по одной на каждый час. Сейчас: '+rows.length+'. Заголовок необязателен.');
 const result=rows.map((r,i)=>{const v=number(r[col]);if(!Number.isFinite(v)||v<0||v>1000000)throw Error('Некорректная нагрузка в строке '+(i+(isHeader?2:1))+'. Укажите число от 0 до 1 000 000 кВт.');return v;});
 // If timestamps are supplied, a full year must be continuous and ordered.
 if(rows[0].length>1){let prev=null;for(let i=0;i<rows.length;i++){const stamp=rows[i][0];let t;
 const ru=stamp.match(/^(\d{2})\.(\d{2})\.(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
 if(ru)t=Date.UTC(+ru[3],+ru[2]-1,+ru[1],+ru[4],+ru[5],+(ru[6]||0));else t=Date.parse(stamp.replace(' ','T')+(/Z$|[+-]\d\d:\d\d$/.test(stamp)?'':'Z'));
 if(!Number.isFinite(t))throw Error('Не удалось прочитать дату в строке '+(i+(isHeader?2:1))+'. Формат: 2026-01-01 00:00.');
 if(prev!==null&&t-prev!==3600000)throw Error('Нарушена почасовая последовательность около строки '+(i+(isHeader?2:1))+'. Уберите повторы и заполните пропуски.');prev=t;}}
 return result;
}
function recommend(results,horizon){
 if(!Number.isFinite(horizon)||horizon<=0)throw Error('Некорректный период сравнения');
 const positive=results.filter(r=>r.savings>0&&r.sold>0&&r.payback!==null);
 const byEffect=(a,b)=>(b.savings*horizon-b.investment)-(a.savings*horizon-a.investment)||b.savings-a.savings||a.investment-b.investment;
 const best=[...positive].sort(byEffect)[0];
 const fallback=[...results].sort((a,b)=>a.investment-b.investment)[0];
 return {result:best||fallback,profitable:!!best&&best.savings*horizon-best.investment>0,fastest:[...positive].sort((a,b)=>a.payback-b.payback)[0]||null};
}
const api={catalog,scheduleHours,evaluate,parseCSV,recommend};if(typeof module!=='undefined')module.exports=api;else root.GPU=api;
})(globalThis);

