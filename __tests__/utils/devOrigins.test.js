/**
 * @jest-environment node
 *
 * next.config.js is written into the image as it reads at build time, so the
 * address of whoever runs the dev server or the build must not end up in it.
 */
const loadConfig = (env) => {
  const saved = { ...process.env }
  Object.assign(process.env, env)
  try {
    let config
    jest.isolateModules(() => {
      config = require('../../next.config.js')
    })
    return config
  } finally {
    process.env = saved
  }
}

test('the dev server answers the site’s own address', () => {
  const env = { NODE_ENV: 'development', NEXT_PUBLIC_BASE_URL: 'https://cinema.example.com:8443/x' }
  expect(loadConfig(env).allowedDevOrigins).toEqual(['cinema.example.com'])
  expect(loadConfig({ ...env, NEXT_PUBLIC_BASE_URL: 'not an address' }).allowedDevOrigins).toEqual([])
})

test('a build holds no address', () => {
  const env = { NODE_ENV: 'production', NEXT_PUBLIC_BASE_URL: 'https://cinema.example.com' }
  expect(JSON.stringify(loadConfig(env))).not.toContain('cinema.example.com')
})
