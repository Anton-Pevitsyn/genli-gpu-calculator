(function(root){
'use strict';
const configurations = { frame: 'Открытая на раме', canopy: 'В шумозащитном кожухе', container: 'В контейнере' };
const smallSource = 'Калькуляция ГЕНЛИ 100–200 кВт с логистикой до Самары. ПНР по согласованной цене.';
const largeSource = 'Прайс ГЕНЛИ EXW 2026-2. Доставка до объекта отдельно.';
const catalog = [
 {power:100, gas:0.38, source:smallSource, options:{frame:[3728673,300000],canopy:[3979587,300000],container:[5389975,300000]}},
 {power:200, gas:0.32, source:smallSource, assumption:true, options:{frame:[5924026,300000],canopy:[6195845,300000],container:[8047710,300000]}},
 {power:315, gas:94/315, source:largeSource, options:{frame:[11614254,300000],container:[14568634,560000]}, recoveryPrice:2574000},
 {power:500, gas:144/500, source:largeSource, options:{frame:[23514185,670000],container:[29491065,1270000]}, recoveryPrice:3770000},
 {power:700, gas:209/700, source:largeSource, options:{frame:[31058065,670000],container:[37034945,1270000]}, recoveryPrice:4160000},
 {power:1000, gas:298/1000, source:largeSource, options:{frame:[45214423,670000],container:[53108803,1270000]}, recoveryPrice:5655000}
];
const heatValue = 1000;
const heatShare = 0.75;
const kWhPerGcal = 4.1868e9 / 3.6e6;
function configure(model, configuration, recoverHeat) {
 const option = model.options[configuration];
 if (!option || (recoverHeat && !model.recoveryPrice)) return null;
 const [price, pnr] = option;
 return {...model, configuration, price, pnr, heatPrice:recoverHeat ? model.recoveryPrice : 0};
}
function scheduleHours(key,custom){return {week8:52*5*8,week12:52*5*12,twotwo:365/2*12,day12:365*12,always:8760,custom:custom}[key]??0;}
function netShare(input) {
 return (1 - input.own / 100) * (1 - input.loss / 100);
}
function peakLoad(input) {
 const offShift = input.schedule !== 'always' && scheduleHours(input.schedule, input.hours) < 8760;
 return Math.max(input.load, offShift ? input.offShiftLoad || 0 : 0);
}
function practicalCascadeLimit(input) {
 const largest = catalog[catalog.length - 1].power;
 const referenceUnits = Math.ceil(peakLoad(input) / (largest * netShare(input)));
 // Use the peak-coverage fleet with the largest catalog module as the reference.
 return referenceUnits >= 4 ? Math.ceil(referenceUnits * 1.5) : null;
}
function allowsCascade(input) {
 const largest = catalog[catalog.length - 1].power * netShare(input);
 return peakLoad(input) > largest || (input.schedule !== 'always' && input.offShiftLoad > 0
  && scheduleHours(input.schedule, input.hours) < 8760);
}
function availableDistribution(units, probability) {
 if (probability <= 0) return [[0, 1]];
 if (probability >= 1) return [[units, 1]];
 // Walk outwards from the binomial mode to avoid underflow for large fleets.
 const mode = Math.floor((units + 1) * probability);
 const weights = [[mode, 1]];
 const odds = probability / (1 - probability);
 let weight = 1;
 for (let k = mode; k > 0; k--) {
  weight *= k / (units - k + 1) / odds;
  if (weight < 1e-15) break;
  weights.push([k - 1, weight]);
 }
 weight = 1;
 for (let k = mode; k < units; k++) {
  weight *= (units - k) / (k + 1) * odds;
  if (weight < 1e-15) break;
  weights.push([k + 1, weight]);
 }
 const sum = weights.reduce((total, [, value]) => total + value, 0);
 return weights.map(([count, value]) => [count, value / sum]);
}
function evaluate(model, input, profile, units = 1) {
 const net = netShare(input);
 const availability = input.availability / 100;
 const shiftHours = profile ? profile.length : scheduleHours(input.schedule, input.hours);
 const offShiftHours = !profile && input.schedule !== 'always' ? Math.max(0, 8760 - shiftHours) : 0;
 const loads = profile ? profile.map(load => [load, 1]) : [[input.load, shiftHours], [input.offShiftLoad || 0, offShiftHours]];
 const availableCounts = availableDistribution(units, availability);
 const minPower = model.power * input.minimum / 100;
 let gross = 0, sold = 0, demand = 0, run = 0;
 for (const [load, hours] of loads) {
  demand += load * hours;
  const requiredPower = load / net;
  const dispatchLimit = Math.min(Math.ceil(requiredPower / model.power), Math.floor(requiredPower / minPower));
  for (const [available, probability] of availableCounts) {
   const running = Math.min(available, dispatchLimit);
   const output = Math.min(running * model.power, requiredPower);
   gross += output * hours * probability;
   sold += output * net * hours * probability;
   run += running * hours * probability;
  }
 }
 const gasVolume = gross * model.gas, gasCost = gasVolume * input.gasPrice;
 const serviceCost = gross * input.service;
 const variable = gasCost + serviceCost, electricSavings = sold * input.gridPrice - variable - input.fixed;
 const heatInvestment = (model.heatPrice || 0) * units;
 const usefulHeat = heatInvestment ? gross * heatShare / kWhPerGcal : 0;
 const heatSavings = usefulHeat * heatValue;
 const savings = electricSavings + heatSavings;
 const electricInvestment = (model.price + model.pnr) * units + input.extra + (units > 1 ? input.cascadeExtra || 0 : 0);
 const investment = electricInvestment + heatInvestment;
 const cost = sold > 0 ? (variable + input.fixed) / sold : null;
 const payback = savings > 0 && sold > 0 ? investment / savings : null;
 const electricPayback = electricSavings > 0 && sold > 0 ? electricInvestment / electricSavings : null;
 return {power:model.power,model,units,investment,electricInvestment,heatInvestment,gross,sold,demand,run,
  hours:shiftHours,offShiftHours,gasVolume,gasCost,serviceCost,fixed:input.fixed,electricSavings,usefulHeat,heatSavings,
  savings,cost,payback,electricPayback,coverage:demand>0?sold/demand:0,utilization:run>0?gross/(run*model.power):0,
  grid:Math.max(0,demand-sold),avoided:sold*input.gridPrice};
}
function compareModel(model, input, cascade, selectedUnits = 1) {
 const results = new Map();
 const result = units => {
  if (!results.has(units)) results.set(units, evaluate(model, input, null, units));
  return results.get(units);
 };
 if (!cascade) return [result(1)];

 const nominalUnits = peakLoad(input) / (netShare(input) * model.power);
 const availability = input.availability / 100;
 const practicalLimit = practicalCascadeLimit(input);
 const minimumUnits = practicalLimit === null ? 2 : Math.max(2, Math.ceil(nominalUnits));
 if (practicalLimit !== null && minimumUnits > practicalLimit) return [];
 const retained = new Set(practicalLimit === null ? [1, 2] : [minimumUnits]);
 if (availability > 0) {
  // Above this useful fleet size, the chance of capacity shortfall is negligible.
  // Choose the bound from load and availability, including a statistical reserve.
  const fullAvailabilityUnits = Math.max(2, Math.ceil(nominalUnits));
  const statisticalLimit = availability === 1 ? fullAvailabilityUnits : Math.min(Number.MAX_SAFE_INTEGER - 1,
   Math.max(2, Math.ceil((nominalUnits + 8 * Math.sqrt(nominalUnits * (1 - availability) + 1)) / availability)));
  const limit = Math.min(statisticalLimit, practicalLimit ?? statisticalLimit);
  if (selectedUnits >= minimumUnits) retained.add(Math.min(selectedUnits, limit));
  const effect = r => r.savings * input.horizon - r.investment;
  const fastest = r => r.investment > 0 ? r.savings / r.investment : r.savings > 0 ? Infinity : -Infinity;
  // From two units onwards, investment is linear and incremental generation
  // declines as the fleet grows. Each economic metric has a single maximum.
  let firstPositive = minimumUnits;
  if (result(limit).savings > 0) {
   let high = limit;
   while (firstPositive < high) {
    const mid = firstPositive + Math.floor((high - firstPositive) / 2);
    if (result(mid).savings > 0) high = mid;
    else firstPositive = mid + 1;
   }
  }
  for (const metric of [effect, fastest]) {
   let low = firstPositive, high = limit;
   while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (metric(result(mid + 1)) > metric(result(mid))) low = mid + 1;
    else high = mid;
   }
   for (const count of [low - 1, low, low + 1]) {
    if (count >= minimumUnits && count <= limit) retained.add(count);
   }
  }
  if (practicalLimit === null) retained.add(limit);
 }
 return [...retained].sort((a,b)=>a-b).map(result);
}
function recommend(results,horizon){
 if(!Number.isFinite(horizon)||horizon<=0)throw Error('Некорректный период сравнения');
 const positive=results.filter(r=>r.savings>0&&r.sold>0&&r.payback!==null);
 const byEffect=(a,b)=>(b.savings*horizon-b.investment)-(a.savings*horizon-a.investment)||b.savings-a.savings||a.investment-b.investment;
 const best=[...positive].sort(byEffect)[0];
 const fallback=[...results].sort((a,b)=>a.investment-b.investment)[0];
 return {result:best||fallback,profitable:!!best&&best.savings*horizon-best.investment>0,fastest:[...positive].sort((a,b)=>a.payback-b.payback)[0]||null};
}
const api={catalog,configurations,configure,heatShare,heatValue,scheduleHours,allowsCascade,practicalCascadeLimit,evaluate,compareModel,recommend};if(typeof module!=='undefined')module.exports=api;else root.GPU=api;
})(globalThis);

