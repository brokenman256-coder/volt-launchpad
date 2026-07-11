/**
 * Offline helper — prints sample bot coin names.
 * Runtime bots: POST /api/bots/launch { "count": 10 }
 */
console.log(`
VOLT Launch Bot
===============
Start the app, then:

  curl -X POST http://localhost:3000/api/bots/launch \\
    -H 'Content-Type: application/json' \\
    -d '{"count":10}'

Each coin gets original SVG meme art (frog/doge/cat/rocket/…),
social links, bonding metrics, and optional verified badge.
`);
