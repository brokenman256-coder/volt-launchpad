// Server-sent events: pushes new chat messages and notifications without reloads.
const streams = new Map(); // userId -> Set<res>

export function subscribe(userId, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  if (!streams.has(userId)) streams.set(userId, new Set());
  const set = streams.get(userId);
  set.add(res);
  if (set.size > 6) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    oldest.end();
  }
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => {
    clearInterval(ping);
    set.delete(res);
  });
}

export function push(userId, event, data) {
  for (const res of streams.get(userId) || []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function disconnect(userId) {
  for (const res of streams.get(userId) || []) res.end();
  streams.delete(userId);
}
