const frame = Buffer.concat([
  Buffer.from([255, 251, 144, 100]),
  Buffer.alloc(413),
]);
export const silent = Buffer.concat(Array(40).fill(frame));
