'use strict';

/**
 * Loaded with "node --require" into every Node process of a test. It writes each attempt to use the
 * network to NETWORK_LOG and lets none of them out. Requests to an AI provider get the answer in
 * NETWORK_ANSWER, or an error if there is none.
 */
const dgram = require('dgram');
const dns = require('dns');
const { EventEmitter } = require('events');
const fs = require('fs');
const https = require('https');
const net = require('net');

const AI_HOSTS = ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com'];
const record = entry => fs.appendFileSync(process.env.NETWORK_LOG, `${JSON.stringify(entry)}\n`);
const blocked = () => Object.assign(new Error('blocked by the test'), { code: 'ECONNREFUSED' });

const realRequest = https.request;
https.request = function (options, onResponse) {
  if (!AI_HOSTS.includes(options && options.hostname)) return realRequest.apply(this, arguments);
  const request = new EventEmitter();
  let body = '';
  request.setTimeout = () => request;
  request.destroy = () => request;
  request.write = text => (body += text);
  request.end = () => {
    record({ host: options.hostname, path: options.path, headers: options.headers, body });
    setImmediate(() => {
      if (!process.env.NETWORK_ANSWER) return request.emit('error', blocked());
      const response = new EventEmitter();
      onResponse(response);
      response.emit('data', process.env.NETWORK_ANSWER);
      response.emit('end');
    });
  };
  return request;
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first] = Array.isArray(args[0]) ? args[0] : args;
  const isLocalPipe = typeof first === 'string' || (first && first.path);
  if (isLocalPipe) return realConnect.apply(this, args);
  record({ connect: typeof first === 'object' ? `${first.host}:${first.port}` : args.join(':') });
  process.nextTick(() => this.destroy(blocked()));
  return this;
};
for (const [owner, name] of [
  [dns, 'lookup'],
  [dns, 'resolve'],
]) {
  owner[name] = (host, ...rest) => {
    record({ dns: host });
    process.nextTick(rest.pop(), blocked());
  };
}
dns.promises.lookup = async host => {
  record({ dns: host });
  throw blocked();
};
dgram.Socket.prototype.send = function () {
  record({ udp: true });
};
