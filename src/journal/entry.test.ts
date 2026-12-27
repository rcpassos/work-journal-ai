import { describe, expect, it } from 'vitest'
import { joinProject, parseEntry, splitProject } from './entry'
import { firstSlot } from './schedule'

// A Saturday, ten in the morning.
const now = new Date(2026, 11, 26, 10, 0)

/** "date time repeat" of a task ending in a phrase, or null when it has none. */
function due(phrase: string): string | null {
  const entry = parseEntry(`[] Enviar fatura ${phrase}`, now)
  if (entry?.schedule == null) return null
  expect(entry.text).toBe('Enviar fatura')
  const { date, time, repeat } = entry.schedule
  return [date, time, repeat && `${repeat.unit}/${repeat.interval}/${repeat.weekdays.join('')}`]
    .filter(Boolean)
    .join(' ')
}

describe('notes', () => {
  it('keeps a plain line as a note, whatever dates it mentions', () => {
    expect(parseEntry('  Falei com o João, ele entrega amanhã ', now)).toEqual({
      kind: 'note',
      text: 'Falei com o João, ele entrega amanhã',
      project: null,
      schedule: null,
    })
  })

  it.each([
    ['#Acme Fixed login', 'Fixed login'],
    ['Fixed login #acme', 'Fixed login'],
    ['#42: fixed login #Acme', '#42: fixed login'],
    ['#ação corrigida #acme', '#ação corrigida'],
    ['#acme #42 Fixed login', '#42 Fixed login'],
    ['#acme #42', '#42'],
    ['#acme Fixed login #42', 'Fixed login #42'],
  ])('files %s under its project', (line, text) => {
    expect(parseEntry(line, now)).toMatchObject({ text, project: 'acme' })
  })

  it('leaves a # in the middle alone', () => {
    expect(parseEntry('Closed #42 for good', now)).toMatchObject({
      text: 'Closed #42 for good',
      project: null,
    })
  })

  it('reads the first word as the project before the last one', () => {
    expect(parseEntry('#42 Fix login #acme', now)).toMatchObject({ text: 'Fix login #acme', project: '42' })
  })

  it.each(['', '   ', '#acme', '[]', 'tarefa:'])('has nothing to add for "%s"', (line) => {
    expect(parseEntry(line, now)).toBeNull()
  })
})

describe('tasks', () => {
  it.each(['[] Send invoice', '[ ] Send invoice', '- [ ] Send invoice', 'todo: Send invoice', 'Tarefa: Send invoice'])(
    'reads "%s" as a task',
    (line) => {
      expect(parseEntry(line, now)).toMatchObject({ kind: 'task', text: 'Send invoice' })
    },
  )

  it('does not take a typed note about a task for one', () => {
    expect(parseEntry('Tarefa de login concluída', now)?.kind).toBe('note')
  })

  it.each([
    ['Tarefa enviar fatura amanhã às 15h.', 'Enviar fatura', '2026-12-27', '15:00'],
    ['Tarefa, enviar fatura amanhã.', 'Enviar fatura', '2026-12-27', null],
    ['Lembra-me de ligar ao João na segunda às 9h30', 'Ligar ao João', '2026-12-28', '09:30'],
    ['Me lembra de ligar para o João daqui a 3 dias', 'Ligar para o João', '2026-12-29', null],
    ['Remind me to call Ana tomorrow at 3pm', 'Call Ana', '2026-12-27', '15:00'],
    ['Lembra-me amanhã às 15h de ligar ao João', 'Ligar ao João', '2026-12-27', '15:00'],
    ['Lembra-me na segunda de enviar a fatura', 'Enviar a fatura', '2026-12-28', null],
    ['Tarefa hoje rever o contrato', 'Rever o contrato', '2026-12-26', null],
    ['Remind me tomorrow at 9 to call Ana', 'Call Ana', '2026-12-27', '09:00'],
  ])('hears "%s" as a task', (line, text, date, time) => {
    const entry = parseEntry(line, now, { spoken: true })
    expect(entry).toMatchObject({ kind: 'task', text, schedule: { date, time } })
  })

  it('does not hear a due date in what a task is about', () => {
    expect(parseEntry('Tarefa segunda versão do relatório', now, { spoken: true })).toMatchObject({
      text: 'Segunda versão do relatório',
      schedule: null,
    })
  })

  it('hears anything else as a note', () => {
    expect(parseEntry('Corrigi o erro do login.', now, { spoken: true })).toMatchObject({
      kind: 'note',
      text: 'Corrigi o erro do login',
    })
  })

  it('takes the project from either side of the date', () => {
    for (const line of ['[] Fatura #acme amanhã', '[] Fatura amanhã #acme', '[] #acme Fatura amanhã']) {
      expect(parseEntry(line, now)).toMatchObject({
        text: 'Fatura',
        project: 'acme',
        schedule: { date: '2026-12-27' },
      })
    }
  })

  it.each([
    ['[] #acme #42 Fatura amanhã', '#42 Fatura'],
    ['[] #acme #42 amanhã', '#42'],
    ['[] #42: fatura amanhã #acme', '#42: fatura'],
    ['[] #42: fatura #acme amanhã', '#42: fatura'],
  ])('keeps the issue number in %s', (line, text) => {
    expect(parseEntry(line, now)).toMatchObject({
      text,
      project: 'acme',
      schedule: { date: '2026-12-27' },
    })
  })
})

describe('when a task is due', () => {
  it.each([
    ['hoje', '2026-12-26'],
    ['amanhã', '2026-12-27'],
    ['para amanhã', '2026-12-27'],
    ['depois de amanhã', '2026-12-28'],
    ['até sexta', '2027-01-01'],
    ['na terça-feira', '2026-12-29'],
    ['no sábado', '2027-01-02'],
    ['próxima segunda', '2026-12-28'],
    ['segunda que vem', '2026-12-28'],
    ['para a semana', '2026-12-28'],
    ['semana que vem', '2026-12-28'],
    ['no próximo mês', '2027-01-01'],
    ['daqui a 3 dias', '2026-12-29'],
    ['daqui a duas semanas', '2027-01-09'],
    ['dia 31', '2026-12-31'],
    ['no dia 5', '2027-01-05'],
    ['31 de dezembro', '2026-12-31'],
    ['a 3 de março de 2027', '2027-03-03'],
    ['today', '2026-12-26'],
    ['by tomorrow', '2026-12-27'],
    ['on friday', '2027-01-01'],
    ['next week', '2026-12-28'],
    ['in 2 weeks', '2027-01-09'],
    ['31 dec', '2026-12-31'],
    ['Jan 5th', '2027-01-05'],
    ['on the 5th', '2027-01-05'],
    ['2027-02-01', '2027-02-01'],
  ])('%s', (phrase, date) => {
    expect(due(phrase)).toBe(date)
  })

  it.each([
    ['às 15h', '2026-12-26 15:00'],
    ['às 15:30', '2026-12-26 15:30'],
    ['às 15h30', '2026-12-26 15:30'],
    ['às 15 horas', '2026-12-26 15:00'],
    ['às 3 da tarde', '2026-12-26 15:00'],
    ['às três e meia da tarde', '2026-12-26 15:30'],
    ['à uma da tarde', '2026-12-26 13:00'],
    ['ao meio-dia', '2026-12-26 12:00'],
    ['às 9', '2026-12-27 09:00'],
    ['amanhã de manhã', '2026-12-27 09:00'],
    ['hoje à noite', '2026-12-26 20:00'],
    ['amanhã às 8 da noite', '2026-12-27 20:00'],
    ['at 3pm', '2026-12-26 15:00'],
    ['tomorrow 9:15', '2026-12-27 09:15'],
    ['friday at noon', '2027-01-01 12:00'],
    ['at 9 on friday', '2027-01-01 09:00'],
  ])('%s', (phrase, moment) => {
    expect(due(phrase)).toBe(moment)
  })

  it.each([
    ['todos os dias às 9h', '2026-12-27 09:00 day/1/'],
    ['todo dia', '2026-12-26 day/1/'],
    ['todos os dias úteis às 17h', '2026-12-28 17:00 week/1/12345'],
    ['todas as segundas às 9h', '2026-12-28 09:00 week/1/1'],
    ['toda segunda-feira', '2026-12-28 week/1/1'],
    ['às segundas e quintas', '2026-12-28 week/1/14'],
    ['aos sábados', '2026-12-26 week/1/6'],
    ['todas as semanas', '2026-12-26 week/1/6'],
    ['de 15 em 15 dias', '2026-12-26 day/15/'],
    ['a cada 2 semanas', '2026-12-26 week/2/6'],
    ['no dia 5 todos os meses', '2027-01-05 month/1/'],
    ['todos os meses no dia 5', '2027-01-05 month/1/'],
    ['every day', '2026-12-26 day/1/'],
    ['every weekday 9:30', '2026-12-28 09:30 week/1/12345'],
    ['every monday and thursday at 9am', '2026-12-28 09:00 week/1/14'],
    ['every other week on friday', '2027-01-01 week/2/5'],
    ['every month', '2026-12-26 month/1/'],
    // The day asked for is a Monday, and the series has no Mondays.
    ['2026-12-28 every friday', '2027-01-01 week/1/5'],
    ['31 dec every year', '2026-12-31 year/1/'],
  ])('%s', (phrase, repeat) => {
    expect(due(phrase)).toBe(repeat)
  })

  it.each([
    'da segunda versão',
    'com 3 anexos',
    'versão 2.10',
    'às 25h',
    'relativa ao ticket 1234',
    'to the second team',
  ])('leaves "%s" in the text', (phrase) => {
    expect(parseEntry(`[] Enviar fatura ${phrase}`, now)).toMatchObject({
      text: `Enviar fatura ${phrase}`,
      schedule: null,
    })
  })

  it('does not strip a task down to nothing', () => {
    expect(parseEntry('[] Amanhã', now)).toMatchObject({ text: 'Amanhã', schedule: null })
  })
})

describe('the line a project is joined to', () => {
  it.each([
    [{ text: 'Rever o plano', project: 'acme' }, 'Rever o plano #acme'],
    [{ text: 'Rever o plano', project: null }, 'Rever o plano'],
    [{ text: '#42: rever', project: 'acme' }, '#42: rever #acme'],
    [{ text: '#42: rever', project: null }, '#42: rever'],
    [{ text: '#42:', project: 'acme' }, '#42: #acme'],
    [{ text: '#ação urgente', project: 'acme' }, '#ação urgente #acme'],
    [{ text: 'Ver #42 hoje', project: 'acme' }, 'Ver #42 hoje #acme'],
    [{ text: 'Rever #42', project: 'acme' }, 'Rever #42 #acme'],
    [{ text: 'Rever #acme', project: 'acme' }, 'Rever #acme #acme'],
    // At the end, these would be read as filed under their first word.
    [{ text: '#42 Rever', project: 'acme' }, '#acme #42 Rever'],
    [{ text: '#42', project: 'acme' }, '#acme #42'],
    [{ text: '#acme Rever', project: 'acme' }, '#acme #acme Rever'],
    [{ text: '#42 Rever #7', project: 'acme' }, '#acme #42 Rever #7'],
  ])('for %o is "%s", and reads back the same', (said, line) => {
    expect(joinProject(said)).toBe(line)
    expect(splitProject(line)).toEqual(said)
  })
})

describe('a repeating series', () => {
  const after = (day: string) => (date: string) => date > day

  it('comes back to the 31st after a short month', () => {
    const monthly = { unit: 'month', interval: 1, weekdays: [] } as const
    expect(firstSlot('2027-01-31', { ...monthly, weekdays: [] }, after('2027-01-31'))).toBe('2027-02-28')
    expect(firstSlot('2027-01-31', { ...monthly, weekdays: [] }, after('2027-02-28'))).toBe('2027-03-31')
  })

  it('keeps its own weeks when it skips some', () => {
    const fortnightly = { unit: 'week' as const, interval: 2, weekdays: [1, 5] }
    expect(firstSlot('2026-12-23', fortnightly, () => true)).toBe('2026-12-25')
    expect(firstSlot('2026-12-23', fortnightly, after('2026-12-25'))).toBe('2027-01-04')
  })
})
