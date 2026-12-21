var r = http.post(MOCK + '/__mock/shutdown', { headers: { 'Content-Type': 'application/json' }, body: '{}' });
console.log('SHUTDOWN status=' + r.status);
