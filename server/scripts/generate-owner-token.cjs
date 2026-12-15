'use strict';
const crypto = require('node:crypto');
const token = crypto.randomBytes(32).toString('base64url');
const hash = crypto.createHash('sha256').update(token).digest('hex');
process.stdout.write('OWNER_TOKEN=' + token + '\nOWNER_TOKEN_SHA256=' + hash + '\n');
