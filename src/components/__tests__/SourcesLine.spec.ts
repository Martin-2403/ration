import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import router from '../../router'
import type { ShownFigure } from '../../data-sources'
import SourcesLine from '../SourcesLine.vue'

const render = (figures: ShownFigure[]) =>
  mount(SourcesLine, { props: { figures }, global: { plugins: [router] } })

const fromOff: ShownFigure = {
  intake: { amount: 12, bySource: { 'off-packaging': 12 }, missing: 0 },
}
const againstReference: ShownFigure = {
  intake: { amount: 5, bySource: { user: 5 }, missing: 0 },
  target: 10,
  limit: 100,
  origin: 'reference',
}

describe('SourcesLine', () => {
  it('renders nothing when no shown figure draws on a source', () => {
    const wrapper = render([{ intake: { amount: 5, bySource: { user: 5 }, missing: 0 } }])

    expect(wrapper.find('footer').exists()).toBe(false)
  })

  it('gives the ODbL notice with both links for Open Food Facts data (ODbL §4.3)', () => {
    const wrapper = render([fromOff])
    const line = wrapper.find('[data-source="off"]')

    expect(line.text()).toBe(
      'Contains information from Open Food Facts, which is made available under the Open Database License (ODbL).',
    )
    const links = line.findAll('a')
    expect(links.map((link) => link.attributes('href'))).toEqual([
      'https://world.openfoodfacts.org',
      'https://opendatacommons.org/licenses/odbl/1-0/',
    ])
    for (const link of links) {
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
    }
  })

  it('names only the sources behind the figures', () => {
    const wrapper = render([againstReference])

    expect(wrapper.findAll('li').map((item) => item.attributes('data-source'))).toEqual([
      'efsa',
      'eu-1169',
    ])
    expect(wrapper.text()).toContain(
      'Upper limits from EFSA, Overview on Tolerable Upper Intake Levels, Version 11 (August 2025).',
    )
    expect(wrapper.text()).toContain(
      'Reference targets from Regulation (EU) No 1169/2011, Annex XIII.',
    )
    expect(wrapper.text()).not.toContain('Open Food Facts')
  })

  it('links to the full notices in Settings', () => {
    const wrapper = render([fromOff])
    const settings = wrapper.findAll('a').find((link) => link.text() === 'Settings')!

    expect(settings.attributes('href')).toBe('/settings#data-sources')
    // In the app, not out of it.
    expect(settings.attributes('target')).toBeUndefined()
  })
})
