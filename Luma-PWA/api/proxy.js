'use strict';
const { handleProxyRequest } = require('../lib/proxy-core');

module.exports = async (req, res) => {
  const q = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams.entries());
  await handleProxyRequest(req, res, q);
};
