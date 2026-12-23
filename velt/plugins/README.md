# Your own ranking algorithms

Put a `.js` file in this folder and restart Velt. It adds to (or takes from) each post's score in the For You feed.

```js
export const name = 'favour short captions';
export function score({ viewerId, post }) {
  // post: { id, creatorId, caption, kind, createdAt }
  return post.caption.length < 40 ? 1 : 0;   // between -5 and 5
}
```

- A plugin runs with the same power as Velt itself. Only add code you wrote or fully trust. Files cannot be uploaded from the website.
- It must answer immediately (no `await`). One that throws 5 times is switched off until restart and shown under Admin → monitor.
- To use an algorithm that runs elsewhere, have a timer in your plugin file fetch its results and let `score` read them.
