'use strict';
const { verifyMediaList, readJsonBody } = require('../lib/proxy-core');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }
  const body = req.body && typeof req.body === 'object' ? req.body : await readJsonBody(req);
  const accepted = await verifyMediaList(body?.addresses, body?.referer || '');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = 200;
  res.end(JSON.stringify({ accepted }));
};
