// Arm ONE command-ack barrier; the first prompt that reaches the relay is held after admission.
var r = http.post(MOCK + '/__mock/barriers', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'b1', point: 'command-ack', timeoutMs: 60000 })
});
console.log('ARM status=' + r.status + ' body=' + r.body);
