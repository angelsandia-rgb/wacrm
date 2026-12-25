import { describe, it, expect } from 'vitest'
import {
  getVertical,
  listVerticals,
  isVerticalSlug,
  hiddenNavKeysFor,
  hiddenSettingsSectionsFor,
  resolveHiddenNavKeys,
  NAV_SECTION_KEYS,
  VERTICAL_SLUGS,
} from './index'
import { getFlowTemplate } from '@/lib/flows/templates'
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events'
import { ORDERS_PIPELINE_NAME, ORDER_PLACED_STAGE_NAME } from '@/lib/shopify/api'
import { validateFlowForActivation } from '@/lib/flows/validate'

describe('vertical registry', () => {
  it('exposes exactly the slugs in the CHECK constraint', () => {
    expect([...VERTICAL_SLUGS].sort()).toEqual(['clinica', 'dropshipping', 'generic', 'hotel'])
  })

  it('isVerticalSlug narrows correctly', () => {
    expect(isVerticalSlug('hotel')).toBe(true)
    expect(isVerticalSlug('generic')).toBe(true)
    expect(isVerticalSlug('clinica')).toBe(true)
    expect(isVerticalSlug('restaurant')).toBe(false)
    expect(isVerticalSlug(null)).toBe(false)
    expect(isVerticalSlug(42)).toBe(false)
  })

  it('getVertical returns null for unknown', () => {
    expect(getVertical('nope')).toBeNull()
  })

  it('listVerticals returns one entry per slug, each self-consistent', () => {
    const all = listVerticals()
    expect(all).toHaveLength(VERTICAL_SLUGS.length)
    for (const v of all) {
      expect(v.slug).toBeTruthy()
      expect(v.label).toBeTruthy()
      expect(Array.isArray(v.customFields)).toBe(true)
      expect(Array.isArray(v.flowTemplateSlugs)).toBe(true)
    }
  })

  it('generic is a no-op kit', () => {
    const g = getVertical('generic')!
    expect(g.customFields).toEqual([])
    expect(g.pipeline).toBeNull()
    expect(g.flowTemplateSlugs).toEqual([])
    expect(g.knowledgeDocs).toEqual([])
    expect(g.aiSystemPromptScaffold).toBeUndefined()
  })

  it('clinica kit is well-formed', () => {
    const c = getVertical('clinica')!
    expect(c.label).toBe('Clínica')
    expect(c.customFields.length).toBeGreaterThan(0)
    expect(c.productCategories.length).toBeGreaterThan(0)
    // a pipeline SEPARATE from the appointments workflow (spec §16),
    // exactly one won stage and it's last
    expect(c.pipeline?.name).toBe('Pacientes')
    const won = c.pipeline!.stages.filter((s) => s.is_won)
    expect(won).toHaveLength(1)
    expect(c.pipeline!.stages.at(-1)?.is_won).toBe(true)
    expect(c.knowledgeDocs.map((d) => d.title)).toEqual(['Servicios y horarios', 'Políticas de la clínica'])
    expect(c.aiSystemPromptScaffold).toBeTruthy()
    // the reminder cron (not the automations engine) drives clinic nudges
    expect(c.automationTemplateSlugs).toEqual([])
    expect(c.accountSettings.catalog_delivery_mode).toBe('digital')
  })

  it('dropshipping kit is well-formed', () => {
    const d = getVertical('dropshipping')!
    expect(isVerticalSlug('dropshipping')).toBe(true)
    // Shopify finds this board and stage by name (src/lib/shopify/api.ts)
    expect(d.pipeline?.name).toBe(ORDERS_PIPELINE_NAME)
    expect(d.pipeline!.stages.map((s) => s.name)).toContain(ORDER_PLACED_STAGE_NAME)
    expect(d.pipeline!.stages.filter((s) => s.is_won)).toHaveLength(1)
    expect(d.pipeline!.stages.at(-1)?.is_won).toBe(true)
    for (const e of d.googleSheetsEvents) expect(WEBHOOK_EVENTS).toContain(e)
    expect(hiddenNavKeysFor('dropshipping')).toEqual(['automations', 'flows', 'calendar'])
    expect(d.aiSystemPromptScaffold).toBeTruthy()
    // Products come from Shopify: the catalog is the product page, not uploaded photos.
    expect(d.accountSettings.catalog_delivery_mode).toBe('digital')
  })

  it('hotel kit is well-formed', () => {
    const h = getVertical('hotel')!
    expect(h.customFields.length).toBeGreaterThan(0)
    expect(h.pipeline?.name).toBe('Reservas')
    // exactly one won stage, and it's the last
    const won = h.pipeline!.stages.filter((s) => s.is_won)
    expect(won).toHaveLength(1)
    expect(h.pipeline!.stages.at(-1)?.is_won).toBe(true)
    expect(h.accountSettings.catalog_delivery_mode).toBe('photos')
    expect(h.aiSystemPromptScaffold).toBeTruthy()
    expect(h.knowledgeDocs.map((d) => d.title)).toEqual(['Tarifas', 'Políticas y horarios'])
  })

  it('every hotel flowTemplateSlug resolves to a valid, activatable template', () => {
    const h = getVertical('hotel')!
    for (const slug of h.flowTemplateSlugs) {
      const tpl = getFlowTemplate(slug)
      expect(tpl, `flow template "${slug}" must exist`).not.toBeNull()
      const issues = validateFlowForActivation(
        {
          name: tpl!.name,
          trigger_type: tpl!.trigger_type,
          trigger_config: tpl!.trigger_config as Record<string, unknown>,
          entry_node_id: tpl!.entry_node_id,
        },
        tpl!.nodes.map((n) => ({
          node_key: n.node_key,
          node_type: n.node_type,
          config: n.config as Record<string, unknown>,
        })),
      )
      expect(
        issues.filter((i) => i.severity === 'error'),
        `flow template "${slug}" should have no activation errors`,
      ).toEqual([])
    }
  })

  it('hidden-key helpers default to empty', () => {
    expect(hiddenNavKeysFor('generic')).toEqual(['automations', 'flows'])
    expect(hiddenNavKeysFor('hotel')).toEqual(['automations', 'flows'])
    expect(hiddenNavKeysFor('bogus')).toEqual(['automations', 'flows'])
    expect(hiddenSettingsSectionsFor('hotel')).toEqual([])
  })

  describe('resolveHiddenNavKeys', () => {
    it('falls back to the vertical default when no per-company override', () => {
      expect(
        resolveHiddenNavKeys({ hidden_nav_keys: null, industry_vertical: 'hotel' }),
      ).toEqual(['automations', 'flows'])
      expect(resolveHiddenNavKeys(null)).toEqual(['automations', 'flows'])
      expect(resolveHiddenNavKeys(undefined)).toEqual(['automations', 'flows'])
    })

    it('an explicit per-company array wins over the vertical default', () => {
      expect(
        resolveHiddenNavKeys({
          hidden_nav_keys: ['broadcasts', 'flows'],
          industry_vertical: 'hotel',
        }),
      ).toEqual(['broadcasts', 'flows'])
    })

    it('an explicit empty array is honoured (shows everything)', () => {
      expect(
        resolveHiddenNavKeys({ hidden_nav_keys: [], industry_vertical: 'hotel' }),
      ).toEqual([])
    })

    it('drops unknown keys so a stale value cannot hide a renamed section', () => {
      expect(
        resolveHiddenNavKeys({
          hidden_nav_keys: ['flows', 'dashboard', 'bogus', 'settings'],
          industry_vertical: 'generic',
        }),
      ).toEqual(['flows'])
    })

    it('every NAV_SECTION_KEYS entry is a real, toggleable key', () => {
      expect(NAV_SECTION_KEYS).not.toContain('dashboard')
      expect(NAV_SECTION_KEYS).not.toContain('settings')
      expect(new Set(NAV_SECTION_KEYS).size).toBe(NAV_SECTION_KEYS.length)
    })
  })
})
