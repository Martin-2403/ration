import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DataSources from '../DataSources.vue'

const render = () => mount(DataSources)

const entry = (wrapper: ReturnType<typeof render>, id: string) =>
  wrapper.find(`[data-source="${id}"]`)

describe('DataSources', () => {
  it('carries the id the footer lines link to', () => {
    expect(render().find('section').attributes('id')).toBe('data-sources')
  })

  it('says the footer lines name only what the figures shown draw on', () => {
    expect(render().text()).toContain(
      'The Day and Evaluation pages name only the sources behind the figures they show.',
    )
  })

  it('gives Open Food Facts its licences and credit', () => {
    const off = entry(render(), 'off')

    expect(off.find('h3').text()).toBe('Open Food Facts')
    expect(off.text()).toContain(
      'Contains information from Open Food Facts, which is made available under the Open Database License (ODbL).',
    )
    expect(off.text()).toContain('Database Contents License (DbCL)')
    expect(off.text()).toContain('© Open Food Facts contributors.')
    expect(off.findAll('a').map((link) => link.attributes('href'))).toEqual([
      'https://world.openfoodfacts.org',
      'https://opendatacommons.org/licenses/odbl/1-0/',
      'https://opendatacommons.org/licenses/dbcl/1-0/',
    ])
  })

  it('cites EFSA with the acknowledgement it asks for', () => {
    const efsa = entry(render(), 'efsa')

    expect(efsa.text()).toContain(
      'Overview on Tolerable Upper Intake Levels as derived by the Scientific Committee on Food (SCF) and the EFSA Panel on Dietetic Products, Nutrition and Allergies (NDA), Version 11 (August 2025).',
    )
    expect(efsa.text()).toContain('Reproduction is authorised provided the source is acknowledged.')
    expect(efsa.find('a').attributes('href')).toBe(
      'https://www.efsa.europa.eu/sites/default/files/2024-05/ul-summary-report.pdf',
    )
  })

  it('cites Regulation (EU) No 1169/2011 by its Official Journal reference', () => {
    const eu = entry(render(), 'eu-1169')

    expect(eu.text()).toContain(
      'Regulation (EU) No 1169/2011, Annex XIII (OJ L 304, 22.11.2011, p. 61).',
    )
    expect(eu.find('a').attributes('href')).toBe(
      'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32011R1169',
    )
  })

  it('opens every link outside the app without an opener', () => {
    for (const link of render().findAll('a')) {
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
    }
  })
})
