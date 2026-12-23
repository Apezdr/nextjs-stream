// The address the e2e rig drives: BASE_URL when it is set, else the site address
// in .env.local (sign-in only works on the address the OAuth providers know),
// else the local server itself.
const { existsSync, readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { parseEnv } = require('node:util')

const envFile = resolve(__dirname, '../.env.local')
const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}

module.exports = process.env.BASE_URL || local.NEXT_PUBLIC_BASE_URL || 'http://localhost:3232'
