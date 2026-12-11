import { expect, test } from 'claude-code/testing'

import { barEighths, chooseModel, effortColor, formatLeft, levelColor, parseEffort, prettyModel } from './format'

test('colors by share used: below 70 green, 70 yellow, 90 red', async () => {
  expect(levelColor(0)).toBe('success')
  expect(levelColor(69)).toBe('success')
  expect(levelColor(70)).toBe('warning')
  expect(levelColor(89)).toBe('warning')
  expect(levelColor(90)).toBe('error')
})

test('effort: xhigh yellow, max red, the rest plain', async () => {
  expect(effortColor('max')).toBe('error')
  expect(effortColor('xhigh')).toBe('warning')
  expect(effortColor('high')).toBeUndefined()
  expect(effortColor('medium')).toBeUndefined()
})

test('model names', async () => {
  expect(prettyModel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(prettyModel('claude-sonnet-4-5[1m]')).toBe('Sonnet 4.5 1M')
  expect(prettyModel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(prettyModel('opus')).toBe('Opus')
  expect(chooseModel('claude-opus-5-5', 'opus')).toBe('claude-opus-5-5')
  expect(chooseModel('claude-opus-5-5', 'sonnet')).toBe('sonnet')
})

test('effort from /effort output or args', async () => {
  expect(parseEffort('Set effort level to max (this session only)')).toBe('max')
  expect(parseEffort('xhigh')).toBe('xhigh')
  expect(parseEffort('nonsense')).toBeNull()
})

test('countdowns', async () => {
  expect(formatLeft(45 * 60_000)).toBe('45m')
  expect(formatLeft((2 * 60 + 13) * 60_000)).toBe('2h13m')
  expect(formatLeft((3 * 1440 + 4 * 60) * 60_000)).toBe('3d04h')
  expect(formatLeft(-1)).toBe('0m')
})

test('bar cells: eighths, and the last never fills below 100%', async () => {
  expect(barEighths(0, 10)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  expect(barEighths(50, 4)).toEqual([8, 8, 0, 0])
  expect(barEighths(99.9, 2)).toEqual([8, 7])
  expect(barEighths(100, 2)).toEqual([8, 8])
  expect(barEighths(120, 2)).toEqual([8, 8])
})
