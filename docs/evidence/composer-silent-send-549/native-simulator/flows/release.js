var r = http.post(MOCK + '/__mock/barriers/b1/release', { headers: { 'Content-Type': 'application/json' }, body: '{}' });
console.log('RELEASE status=' + r.status);
// Give the app up to 20 s to deliver the second message; read the mock's admissions, not a sleep.
var t0 = Date.now(), n = 0;
while (Date.now() - t0 < 20000) {
  var g = http.get(MOCK + '/__mock/startup');
  n = (g.body.match(/"commandId"/g) || []).length;
  if (n >= 4) break; // each admission is listed with a commandId in its entry (and barrier echo)
  var t1 = Date.now(); while (Date.now() - t1 < 300) {}
}
console.log('POST_RELEASE_WAIT_MS=' + (Date.now() - t0));
