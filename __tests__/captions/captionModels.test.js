import { captionModelChoices } from '@src/lib/captions/captionModels'

const model = (name, overrides = {}) => ({
  name,
  label: name,
  note: null,
  downloadBytes: 1,
  memoryBytes: 1,
  multilingual: false,
  installed: false,
  downloading: false,
  problem: null,
  warning: null,
  ...overrides,
})
const server = (label, models, error = null) => ({ id: label, label, error, models })

describe('captionModelChoices', () => {
  it('lists every model once, in the processors’ order', () => {
    const choices = captionModelChoices([
      server('One', [model('base.en'), model('small.en')]),
      server('Two', [model('base.en'), model('small.en'), model('big')]),
    ])
    expect(choices.map(({ name }) => name)).toEqual(['base.en', 'small.en', 'big'])
  })

  it('keeps a model that one server can run, and names the server that cannot', () => {
    const [small] = captionModelChoices([
      server('One', [model('small.en')]),
      server('Two', [model('small.en', { problem: 'Needs memory' })]),
    ])
    expect(small.unusable).toBe(false)
    expect(small.remarks).toEqual([{ server: 'Two', text: 'Needs memory' }])
  })

  it('marks a model no server can run, naming each server', () => {
    const [small] = captionModelChoices([
      server('One', [model('small.en', { problem: 'Needs memory' })]),
      server('Two', [model('small.en', { problem: 'Needs memory' })]),
    ])
    expect(small.unusable).toBe(true)
    expect(small.remarks).toEqual([
      { server: 'One', text: 'Needs memory' },
      { server: 'Two', text: 'Needs memory' },
    ])
  })

  it('names the only server that answered when there are others', () => {
    const [small] = captionModelChoices([
      server('One', [model('small.en', { problem: 'Needs memory' })]),
      server('Two', [], 'did not answer'),
    ])
    expect(small.remarks).toEqual([{ server: 'One', text: 'Needs memory' }])
  })

  it('a warning does not make a model unusable, and the only server needs no name', () => {
    const [big] = captionModelChoices([server('One', [model('big', { warning: 'Slow here' })])])
    expect(big.unusable).toBe(false)
    expect(big.remarks).toEqual([{ server: null, text: 'Slow here' }])
  })

  it('leaves out a server that did not answer', () => {
    const choices = captionModelChoices([server('One', [model('base.en')]), server('Two', [], 'did not answer')])
    expect(choices).toHaveLength(1)
    expect(choices[0].remarks).toEqual([])
    expect(captionModelChoices([server('Two', [], 'did not answer')])).toEqual([])
  })
})
