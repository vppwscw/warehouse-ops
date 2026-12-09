'use strict';
const assert=require('node:assert/strict');
const p=require('../js/productivity.js');

assert.equal(p.localDate(new Date('2026-12-10T17:30:00.000Z')),'2026-12-11','Bangkok date boundary');
assert.deepEqual(p.rangePreset('month',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-12-01',to:'2026-12-11'});
assert.deepEqual(p.rangePreset('lastmonth',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-11-01',to:'2026-11-30'});
assert.deepEqual(p.rangePreset('7d',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-12-05',to:'2026-12-11'});
assert.equal(p.roundHalfUp(70.5),71);
assert.deepEqual(p.aggregateTop([
  {brand:'VESPA',model:'SPRINT',quantity:2},
  {brand:'VESPA',model:'SPRINT',quantity:3},
  {brand:'APRILLIA',model:'UNKNOWN',quantity:1}
]),[
  {brand:'VESPA',model:'SPRINT',quantity:5},
  {brand:'APRILLIA',model:'UNKNOWN',quantity:1}
]);
assert.deepEqual(p.aggregateLocation([{location:'A-01',units:2},{location:'A-01',units:4},{location:'PDI',units:1}]),[
  {location:'A-01',units:6},{location:'PDI',units:1}
]);
assert.equal(p.esc('<img src=x onerror=alert(1)>'),'&lt;img src=x onerror=alert(1)&gt;');
console.log('Productivity self-check passed: Bangkok ranges, inclusive bounds, aggregation, rounding, escaping');
