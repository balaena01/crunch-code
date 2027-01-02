export function parseRequestUrl(req, res, sendJson) {
  try {
    return new URL(req.url, `http://${req.headers.host}`);
  } catch {
    sendJson(res, 400, { error: 'bad request url' });
    req.resume();
    return null;
  }
}

// Node's HTTP listeners do not await the returned promise.
export function safeRequestHandler(handler, onError) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      try {
        await onError(err, req, res);
      } catch {
        res.destroy();
      }
    }
  };
}
