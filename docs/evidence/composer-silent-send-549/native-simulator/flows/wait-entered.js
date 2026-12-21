// Poll (no guessed sleep) until the mock says the barrier is `entered`.
var t0 = Date.now(), ok = false;
while (Date.now() - t0 < 30000) {
  var r = http.get(MOCK + '/__mock/startup');
  if (/"state":\s*"entered"/.test(r.body)) { ok = true; break; }
  var t1 = Date.now(); while (Date.now() - t1 < 150) {}
}
console.log('BARRIER_ENTERED=' + ok + ' after_ms=' + (Date.now() - t0));
