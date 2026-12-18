import { FeedbackToast } from '../renderer/ui/result-toast.js';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Input } from '@heroui/react/input';
import { Checkbox } from '@heroui/react/checkbox';
import { Tabs } from '@heroui/react/tabs';
import { ToggleButton } from '@heroui/react/toggle-button';
import { ToggleButtonGroup } from '@heroui/react/toggle-button-group';
import {
  Icon,
  IconButton,
  Status,
  Drawer,
  iconNames,
  iconMetadata,
  type IconName,
} from '../renderer/ui/components.js';
import { UiSearchField } from '../renderer/ui/ui-search-field.js';
import { UiSelect } from '../renderer/ui/ui-select.js';
import { UiSwitch } from '../renderer/ui/ui-switch.js';
import {
  SettingsFormGroup,
  SettingsFormRow,
} from '../renderer/pages/settings/settings-form-row.js';
import { SettingsListRow } from '../renderer/pages/settings/settings-list-row.js';
import { MessageMarkdown } from '../renderer/pages/chat/messages/message-markdown.js';
import { UserMessageText } from '../renderer/pages/chat/messages/user-message-text.js';
import { PermissionMenu } from '../renderer/pages/chat/permission-menu.js';
import { useModelFavorites } from '../renderer/pages/models/model-favorites.js';
import { ModelPicker } from '../renderer/pages/models/model-picker.js';
import type { RuntimeModelSelection, ChatProfile } from '@hi-harness/contracts';
import { desktopLanguage, t } from '../renderer/i18n/locale.js';
import { wbText, tokenLabel } from './style-workbench-copy.js';
import { useWorkbenchTheme } from './style-workbench-state.js';
import { resolvedColor, resolvedMetric, themeProperty } from '../renderer/app/theme-style.js';
import { OfficialSamples } from './style-workbench-official.js';
import { DateInput, TimeInput } from '../renderer/ui/date-input.js';
import { CardDateRange } from '../renderer/pages/chat/cards/card-date-range.js';
import { PagesGallery } from './style-workbench-pages.js';
import {
  EmptyStateSamples,
  ResponsiveControlSamples,
  DividerSamples,
} from './style-workbench-quality.js';
import { AvatarSamples } from './style-workbench-avatar.js';
import { ColorFoundations } from './style-workbench-colors.js';
import { NavigationIcon } from '../renderer/app/navigation-icon.js';
import { TooltipSamples } from './style-workbench-tooltips.js';
import { TopicIconGuidelines } from './style-workbench-idea-icons.js';
import './style-workbench.css';

type WorkbenchState = ReturnType<typeof useWorkbenchTheme>;
declare const __HH_BUILD_INFO__: { version: string };
const ignore = () => {};
const sections = ['foundation', 'components', 'scenes', 'pages', 'icons'] as const;
const sectionIcons: Record<(typeof sections)[number], IconName> = {
  foundation: 'sliders',
  components: 'apps',
  icons: 'puzzle',
  scenes: 'computer',
  pages: 'folder',
};

function Panel({
  title,
  source,
  children,
  id,
}: {
  title: string;
  source?: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <article className="wb-panel" id={id}>
      <header>
        <h3>{title}</h3>
        {source && <span className="wb-source-tag">{source}</span>}
      </header>
      <div className="wb-panel-body wb-product">{children}</div>
    </article>
  );
}

function ColorControl({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange(value: string): void;
}) {
  const color = resolvedColor(value);
  const picker = /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(color) ? color.slice(0, 7) : '#ffffff';
  return (
    <label className="wb-color-control" id={`wb-token-${name}`}>
      <span className="wb-color-input" style={{ backgroundColor: value }}>
        <input
          type="color"
          value={picker}
          aria-label={`${tokenLabel(name)} · ${wbText('pickColor')}`}
          onChange={(event) =>
            onChange(event.target.value + (color.length === 9 ? color.slice(7) : ''))
          }
        />
      </span>
      <span className="wb-token-label">
        {tokenLabel(name)}
        <code>
          --{themeProperty(name)}
          {value.startsWith('var(') && value !== `var(--${themeProperty(name)})`
            ? ` → ${value}`
            : ''}
        </code>
      </span>
      <input
        className="wb-value"
        aria-label={`${tokenLabel(name)} · ${wbText('colorValue')}`}
        value={color}
        data-ui-tooltip={value}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function MetricControl({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange(value: string): void;
}) {
  const shadow = name.endsWith('-shadow') || name.endsWith('-focus-ring');
  if (shadow) {
    const choices = name.endsWith('-focus-ring')
      ? ['none', '0 0 0 1px var(--focus)']
      : ['none', 'var(--field-shadow)', 'var(--surface-shadow)', 'var(--overlay-shadow)'];
    return (
      <label className="wb-metric-control">
        <span>
          {tokenLabel(name)}
          <code>--{name}</code>
        </span>
        <select value={value} onChange={(event) => onChange(event.target.value)}>
          {!choices.includes(value) && <option value={value}>{wbText('preview')}</option>}
          {choices.map((choice, index) => (
            <option key={choice} value={choice}>
              {
                (name.endsWith('-focus-ring')
                  ? [wbText('none'), wbText('thinFocus')]
                  : [
                      wbText('none'),
                      wbText('fieldShadow'),
                      wbText('surfaceShadow'),
                      wbText('overlayShadow'),
                    ])[index]
              }
            </option>
          ))}
        </select>
      </label>
    );
  }
  const stroke = name === 'hh-icon-stroke';
  const opacity = name === 'hh-disabled-opacity';
  const lineHeight = name === 'hh-message-line-height';
  const contentWidth = name === 'hh-chat-content-width';
  const dialogWidth = name === 'hh-dialog-width';
  const unitless = stroke || opacity || lineHeight;
  const font = name.includes('font-size');
  const height =
    !lineHeight &&
    (name.includes('height') || name === 'hh-calendar-day-size' || name === 'hh-calendar-nav-size');
  const icon = name === 'hh-icon-size' || name === 'hh-navigation-icon-size';
  const border = name.endsWith('border-width') || name === 'hh-divider-width';
  const min = lineHeight
    ? 1.2
    : dialogWidth
      ? 480
      : contentWidth
        ? 320
        : stroke
          ? 0.5
          : font
            ? 10
            : height
              ? 24
              : icon
                ? 12
                : 0;
  const max = lineHeight
    ? 2
    : contentWidth || dialogWidth
      ? 1200
      : opacity
        ? 1
        : stroke
          ? 3
          : border
            ? 4
            : font
              ? 24
              : height
                ? 56
                : icon
                  ? 32
                  : 40;
  const step = unitless ? 0.05 : border ? 0.5 : 1;
  const number = resolvedMetric(value, unitless);
  return (
    <label className="wb-metric-control" id={`wb-token-${name}`}>
      <span>
        {tokenLabel(name)}
        <code>--{name}</code>
      </span>
      <div className="wb-metric-inputs">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={number}
          aria-label={tokenLabel(name)}
          onChange={(event) => onChange(event.target.value + (unitless ? '' : 'px'))}
        />
        <span className="wb-number">
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={number}
            aria-label={`${tokenLabel(name)} ${value}`}
            onChange={(event) => {
              const next = event.target.valueAsNumber;
              if (Number.isFinite(next) && next >= min && next <= max)
                onChange(String(next) + (unitless ? '' : 'px'));
            }}
          />
          {!unitless && <small>px</small>}
        </span>
      </div>
    </label>
  );
}

function Inspector({ state }: { state: WorkbenchState }) {
  const [group, setGroup] = useState<'colors' | 'metrics'>('metrics');
  const metricGroups = [
    {
      title: wbText('dimensions'),
      names: Object.keys(state.theme.metrics).filter(
        (name) =>
          /height|radius|calendar.*size|content-width|dialog-width/.test(name) &&
          !name.includes('line-height'),
      ),
    },
    {
      title: wbText('typography'),
      names: Object.keys(state.theme.metrics).filter((name) => /font|icon|line-height/.test(name)),
    },
    {
      title: wbText('spacing'),
      names: Object.keys(state.theme.metrics).filter((name) => /space|padding|gap/.test(name)),
    },
    {
      title: wbText('effects'),
      names: Object.keys(state.theme.metrics).filter((name) =>
        /shadow|focus|opacity|border-width|divider-width/.test(name),
      ),
    },
  ];
  return (
    <aside className="wb-inspector" aria-label={wbText('parameters')}>
      <div className="wb-inspector-head">
        <div>
          <Icon name="sliders" />
          <h2>{wbText('parameters')}</h2>
        </div>
        <p>{wbText('parametersHint')}</p>
      </div>
      <div className="wb-inspector-tabs">
        <button
          id="wb-inspector-metrics"
          type="button"
          aria-pressed={group === 'metrics'}
          onClick={() => setGroup('metrics')}
        >
          {wbText('dimensions')}
        </button>
        <button
          id="wb-inspector-colors"
          type="button"
          aria-pressed={group === 'colors'}
          onClick={() => setGroup('colors')}
        >
          {wbText('colors')}
        </button>
      </div>
      <fieldset
        className="wb-inspector-body"
        aria-label={wbText('parameters')}
        disabled={state.saving || state.loading}
      >
        {group === 'colors'
          ? Object.entries(state.theme.colors).map(([name, value]) => (
              <ColorControl
                key={name}
                name={name}
                value={value}
                onChange={(next) => state.update('colors', name, next)}
              />
            ))
          : metricGroups.map((item) => (
              <details className="wb-token-group" key={item.title} open>
                <summary>{item.title}</summary>
                {item.names.map((name) => (
                  <MetricControl
                    key={name}
                    name={name}
                    value={state.theme.metrics[name as keyof typeof state.theme.metrics]}
                    onChange={(next) => state.update('metrics', name, next)}
                  />
                ))}
              </details>
            ))}
      </fieldset>
      <footer>
        <span>{wbText('source')}</span>
        <code>{state.source}</code>
        {!state.loading && !state.canSave && <p>{wbText('readOnly')}</p>}
      </footer>
    </aside>
  );
}

function Foundations({ state }: { state: WorkbenchState }) {
  return (
    <>
      <Panel title={wbText('colors')} source="HeroUI tokens + 产品覆盖">
        <ColorFoundations theme={state.theme} mode={state.mode} />
      </Panel>
      <div className="wb-two-up">
        <Panel title={wbText('typography')} source="hhTheme.metrics">
          <div className="wb-type-example">
            <small>24 / 600</small>
            <h3>{wbText('headingSample')}</h3>
          </div>
          <div className="wb-type-example">
            <small>{resolvedMetric(state.theme.metrics['hh-font-size-base'])} px</small>
            <p>{wbText('bodySample')}</p>
          </div>
          <div className="wb-type-example">
            <small>{resolvedMetric(state.theme.metrics['hh-font-size-sm'])} px</small>
            <span>{wbText('captionSample')}</span>
          </div>
        </Panel>
        <Panel title={wbText('spacing')} source="4 px scale">
          <div className="wb-spacing-scale">
            {[1, 2, 3, 4, 5, 6].map((index) => (
              <div key={index}>
                <span>{index}</span>
                <i style={{ width: `calc(var(--hh-space-${index}) * 4)` }} />
                <code>
                  {resolvedMetric(
                    state.theme.metrics[`hh-space-${index}` as keyof typeof state.theme.metrics],
                  )}{' '}
                  px
                </code>
              </div>
            ))}
          </div>
        </Panel>
      </div>
      <Panel title={wbText('dimensions')} source="hhTheme.metrics">
        <div className="wb-shapes">
          {[
            'hh-button-radius',
            'hh-control-radius',
            'hh-card-radius',
            'hh-menu-radius',
            'hh-overlay-radius',
          ].map((name) => (
            <div key={name}>
              <span style={{ borderRadius: `var(--${name})` }}>
                <Icon name={name === 'hh-radius-xl' ? 'apps' : 'folder'} />
              </span>
              <strong>{tokenLabel(name)}</strong>
              <code>
                {resolvedMetric(state.theme.metrics[name as keyof typeof state.theme.metrics])} px
              </code>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title={wbText('dividers')} source="hh-divider-width">
        <DividerSamples />
      </Panel>
    </>
  );
}

function ComponentGallery() {
  const [selection, setSelection] = useState('standard');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const options = [
    { value: 'standard', label: wbText('optionOne') },
    { value: 'compact', label: wbText('optionTwo') },
    { value: 'comfortable', label: wbText('optionThree') },
    { value: 'disabled', label: wbText('optionDisabled'), disabled: true },
  ];
  return (
    <>
      <nav className="wb-component-index" aria-label={wbText('controlIndex')}>
        {[
          ['wb-settings-form', wbText('form')],
          ['wb-controls-fields', wbText('inputs')],
          ['wb-controls-switches', wbText('switches')],
          ['wb-controls-filters', wbText('tabsAndFilters')],
          ['wb-controls-actions', wbText('buttons')],
          ['wb-controls-feedback', wbText('emptyStates')],
          ['wb-controls-navigation', wbText('navigationStates')],
          ['wb-controls-tooltips', wbText('tooltips')],
          ['wb-controls-avatars', wbText('avatars')],
        ].map(([id, label]) => (
          <button
            type="button"
            key={id}
            onClick={() => document.getElementById(id!)?.scrollIntoView({ block: 'start' })}
          >
            {label}
          </button>
        ))}
      </nav>
      <SettingsFormGallery />
      <Panel id="wb-controls-fields" title={wbText('inputs')} source="UiSearchField / HeroUI Input">
        <div className="wb-state-grid wb-fields-grid">
          <div>
            <span>{wbText('search')}</span>
            <UiSearchField
              value={search}
              onChange={setSearch}
              ariaLabel={wbText('search')}
              placeholder={wbText('searchPlaceholder')}
            />
          </div>
          <div>
            <span>{wbText('regular')}</span>
            <Input
              variant="secondary"
              fullWidth
              placeholder={wbText('inputPlaceholder')}
              aria-label={wbText('inputLabel')}
            />
          </div>
          <div>
            <span>{wbText('disabled')}</span>
            <Input
              variant="secondary"
              fullWidth
              placeholder={wbText('inputPlaceholder')}
              aria-label={`${wbText('inputLabel')} ${wbText('disabled')}`}
              disabled
            />
          </div>
        </div>
      </Panel>
      <Panel title={wbText('selects')} source="UiSelect · Radix">
        <div className="wb-state-grid wb-fields-grid">
          <div>
            <span>{wbText('regular')}</span>
            <UiSelect
              label={wbText('optionLabel')}
              value={selection}
              options={options}
              onChange={setSelection}
              appearance="compact"
            />
          </div>
          <div>
            <span>{wbText('fields')}</span>
            <UiSelect
              label={wbText('optionLabel')}
              value={selection}
              options={options}
              onChange={setSelection}
            />
          </div>
          <div>
            <span>{wbText('disabled')}</span>
            <UiSelect
              label={wbText('optionLabel')}
              value={selection}
              options={options}
              onChange={setSelection}
              disabled
              appearance="compact"
            />
          </div>
        </div>
      </Panel>
      <DateGallery />
      <SwitchGallery />
      <Panel title={wbText('checkboxSample')} source="HeroUI Checkbox">
        <div className="wb-inline">
          <Checkbox defaultSelected>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              {wbText('checkboxSample')}
            </Checkbox.Content>
          </Checkbox>
          <Checkbox isDisabled>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              {wbText('disabled')}
            </Checkbox.Content>
          </Checkbox>
        </div>
      </Panel>
      <Panel
        id="wb-controls-filters"
        title={wbText('tabsAndFilters')}
        source="HeroUI Tabs / ToggleButtonGroup"
      >
        <Tabs className="hh-underline-tabs" variant="secondary" defaultSelectedKey="standard">
          <Tabs.ListContainer>
            <Tabs.List aria-label={wbText('tabsAndFilters')}>
              {options.slice(0, 3).map(({ value, label }) => (
                <Tabs.Tab key={value} id={value}>
                  {label}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          {options.slice(0, 3).map(({ value, label }) => (
            <Tabs.Panel key={value} id={value}>
              <p>{label}</p>
            </Tabs.Panel>
          ))}
        </Tabs>
        <ToggleButtonGroup
          className="items-switch"
          aria-label={wbText('optionLabel')}
          defaultSelectedKeys={['standard']}
          selectionMode="single"
          disallowEmptySelection
          isDetached
          size="sm"
        >
          {options.map(({ value, label, disabled }) => (
            <ToggleButton key={value} id={value} isDisabled={Boolean(disabled)}>
              {label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Panel>
      <Panel id="wb-controls-actions" title={wbText('buttons')} source=".pill">
        <div className="wb-state-grid">
          <div>
            <span>{wbText('primary')}</span>
            <button className="pill primary" type="button">
              {wbText('buttonSample')}
            </button>
          </div>
          <div>
            <span>{wbText('regular')}</span>
            <button className="pill" type="button">
              {wbText('secondarySample')}
            </button>
          </div>
          <div>
            <span>{wbText('disabled')}</span>
            <button className="pill primary" type="button" disabled>
              {wbText('buttonSample')}
            </button>
          </div>
        </div>
      </Panel>
      <Panel title={wbText('iconButtons')} source="IconButton">
        <div className="wb-state-grid">
          <div>
            <span>{wbText('regular')}</span>
            <div className="wb-inline">
              <IconButton icon="search" label={wbText('search')} onClick={ignore} />
              <IconButton icon="copy" label={wbText('copy')} onClick={ignore} />
              <IconButton icon="more" label={wbText('more')} onClick={ignore} />
            </div>
          </div>
          <div>
            <span>{wbText('selected')}</span>
            <div className="wb-inline wb-selected-sample">
              <IconButton icon="pin" label={wbText('selected')} onClick={ignore} />
            </div>
          </div>
          <div>
            <span>{wbText('disabled')}</span>
            <div className="wb-inline">
              <IconButton icon="copy" label={wbText('copy')} disabled onClick={ignore} />
              <IconButton icon="trash" label={wbText('disabled')} disabled onClick={ignore} />
            </div>
          </div>
        </div>
      </Panel>
      <Panel
        id="wb-controls-navigation"
        title={wbText('navigationStates')}
        source="Gravity 2.24 / 产品选中变体"
      >
        <NavigationIconSamples />
      </Panel>
      <Panel
        id="wb-controls-tooltips"
        title={wbText('tooltips')}
        source="UiTooltip / ui-tooltip.css"
      >
        <TooltipSamples />
      </Panel>
      <Panel id="wb-controls-feedback" title={wbText('emptyStates')} source="UiEmptyState">
        <EmptyStateSamples />
      </Panel>
      <div className="wb-two-up">
        <Panel title={wbText('status')} source="Status">
          <div className="wb-inline">
            <Status>{wbText('online')}</Status>
            <Status paused>{wbText('paused')}</Status>
          </div>
        </Panel>
        <Panel title={wbText('surfaces')} source="Drawer">
          <button className="pill" type="button" onClick={() => setOpen(true)}>
            {wbText('openDrawer')}
          </button>
        </Panel>
      </div>
      <Panel id="wb-controls-avatars" title={wbText('avatars')} source="AccountAvatar / PetFrame">
        <AvatarSamples />
      </Panel>
      <details className="wb-source-reference">
        <summary>{wbText('referenceSamples')}</summary>
        <p>{wbText('referenceSamplesHint')}</p>
        <Panel title={wbText('officialSamples')} source="@heroui/styles 3.2.8">
          <OfficialSamples />
        </Panel>
      </details>
      {open && (
        <Drawer title={wbText('drawerTitle')} onClose={() => setOpen(false)}>
          <p>{wbText('drawerBody')}</p>
          <div className="detail-actions">
            <button className="pill primary" type="button" onClick={() => setOpen(false)}>
              {wbText('close')}
            </button>
          </div>
        </Drawer>
      )}
    </>
  );
}

function SettingsFormGallery() {
  const [installed, setInstalled] = useState(false);
  const [dark, setDark] = useState(false);
  const [language, setLanguage] = useState<string>(desktopLanguage);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const darkModeLabel = t('settings.appearance.darkMode');
  const languageLabel = t('settings.language.label');
  const feedbackLabel = t('settings.general.feedback');
  const languages = [
    { value: 'zh-CN', label: '简体中文' },
    { value: 'en', label: 'English' },
  ];

  return (
    <Panel
      id="wb-settings-form"
      title={wbText('form')}
      source="SettingsFormGroup / SettingsFormRow / SettingsListRow"
    >
      <p className="wb-settings-form-note">{wbText('formSampleHint')}</p>
      <SettingsFormGroup>
        <SettingsFormRow
          label={t('settings.egoLiteInstall.egoLiteBrowser')}
          description={t('settings.egoLiteInstall.letHhBrowseFindInformation')}
          action={
            installed ? (
              <span className="settings-list-status ready" role="status">
                {t('settings.egoLiteInstall.installed')}
              </span>
            ) : (
              <button type="button" className="pill primary" onClick={() => setInstalled(true)}>
                {t('settings.egoLiteInstall.install')}
              </button>
            )
          }
        />
        <SettingsFormRow
          label={t('settings.computerUseAccess.computerUseAppPermissions')}
          description={t('settings.computerUseAccess.noPersistentPermissionsSelectAlways')}
          action={
            <span className="settings-list-status">
              {t('settings.computerUseAccess.noneAllowed')}
            </span>
          }
        />
        <SettingsFormRow
          label={darkModeLabel}
          action={
            <UiSwitch
              checked={dark}
              aria-label={darkModeLabel}
              onClick={() => setDark((value) => !value)}
            />
          }
        />
        <SettingsFormRow
          label={languageLabel}
          action={
            <UiSelect
              label={languageLabel}
              value={language}
              options={languages}
              appearance="compact"
              onChange={setLanguage}
            />
          }
        />
        <SettingsListRow
          name={feedbackLabel}
          logo={null}
          description=""
          status={null}
          ready={false}
          onOpen={() => setFeedbackOpen(true)}
        />
        <SettingsFormRow
          label={t('settings.version.heading')}
          action={<span className="settings-list-status">{__HH_BUILD_INFO__.version}</span>}
        />
      </SettingsFormGroup>
      {feedbackOpen && (
        <Drawer title={feedbackLabel} onClose={() => setFeedbackOpen(false)}>
          <p>{wbText('formSampleHint')}</p>
        </Drawer>
      )}
    </Panel>
  );
}

function NavigationIconSamples() {
  const [active, setActive] = useState<IconName>('rail-chat');
  const navigation = [
    { name: 'rail-chat', label: wbText('navChat') },
    { name: 'rail-ideas', label: wbText('navIdeas') },
    { name: 'goals', label: wbText('navGoals') },
    { name: 'progress-feed', label: wbText('navProgress') },
    { name: 'rail-items', label: wbText('navItems') },
  ] as const;
  return (
    <div className="wb-navigation-demo">
      <p>{wbText('navigationStateHint')}</p>
      <div className="wb-navigation-state-compare">
        <span>
          <NavigationIcon name={active} active={false} />
          <small>{wbText('regular')}</small>
        </span>
        <span>
          <NavigationIcon name={active} active />
          <small>{wbText('selected')}</small>
        </span>
      </div>
      <div
        className="wb-navigation-state-buttons"
        role="group"
        aria-label={wbText('navigationStates')}
      >
        {navigation.map((item) => (
          <button
            key={item.name}
            type="button"
            aria-pressed={active === item.name}
            onClick={() => setActive(item.name)}
          >
            <NavigationIcon name={item.name} active={active === item.name} />
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function SwitchGallery() {
  const [checked, setChecked] = useState(true);
  return (
    <Panel id="wb-controls-switches" title={wbText('switches')} source="UiSwitch · HeroUI Switch">
      <div className="wb-state-grid">
        {(['sm', 'md', 'lg'] as const).map((size) => (
          <div key={size}>
            <span>{size}</span>
            <UiSwitch
              size={size}
              checked={checked}
              aria-label={`${wbText('switchSample')} ${size}`}
              onClick={() => setChecked(!checked)}
            />
          </div>
        ))}
        <div>
          <span>{wbText('disabled')}</span>
          <div className="wb-inline">
            <UiSwitch
              checked
              aria-label={`${wbText('switchSample')} ${wbText('disabled')}`}
              disabled
            />
            <UiSwitch
              checked={false}
              aria-label={`${wbText('switchSample')} ${wbText('disabled')}`}
              disabled
            />
          </div>
        </div>
      </div>
    </Panel>
  );
}

function DateGallery() {
  const [date, setDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  const [time, setTime] = useState('09:30');
  const [range, setRange] = useState(() => ({ start: `${date}T09:00`, end: `${date}T18:00` }));
  return (
    <Panel
      id="wb-controls-dates"
      title={wbText('dates')}
      source="DateInput / TimeInput / CardDateRange"
    >
      <div className="wb-state-grid wb-fields-grid">
        <div>
          <span>{wbText('dateLabel')}</span>
          <DateInput aria-label={wbText('dateLabel')} value={date} onValueChange={setDate} />
        </div>
        <div>
          <span>{wbText('timeLabel')}</span>
          <TimeInput aria-label={wbText('timeLabel')} value={time} onValueChange={setTime} />
        </div>
        <div>
          <span>{wbText('disabled')}</span>
          <DateInput
            aria-label={`${wbText('dateLabel')} ${wbText('disabled')}`}
            value={date}
            disabled
            onValueChange={ignore}
          />
        </div>
      </div>
      <div className="wb-date-range">
        <span>{wbText('dateRangeLabel')}</span>
        <CardDateRange
          start={range.start}
          end={range.end}
          disabled={false}
          onChange={(patch) =>
            setRange((current) => ({
              start: patch.startValue ?? current.start,
              end: patch.endValue ?? current.end,
            }))
          }
        />
      </div>
    </Panel>
  );
}

function IconGallery() {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<IconName>('search');
  const filtered = iconNames.filter((name) =>
    `${name} ${iconMetadata[name].source}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const source = iconMetadata[selected];
  return (
    <Panel title={`${iconNames.length} ${wbText('allIcons')}`} source="Gravity UI / HeroUI">
      <div className="wb-icon-toolbar">
        <input
          type="search"
          placeholder={wbText('iconSearch')}
          value={query}
          aria-label={wbText('iconSearch')}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="wb-icon-sizes">
          {[12, 16, 20, 24].map((size) => (
            <span key={size}>
              <span
                style={
                  {
                    '--hh-icon-size': `${size}px`,
                    '--hh-control-icon-size': `${size}px`,
                  } as CSSProperties
                }
              >
                <Icon name={selected} />
              </span>
              <code>{size}</code>
            </span>
          ))}
        </div>
      </div>
      <p className="wb-icon-source">
        <strong>{selected}</strong>
        <span>→ {source.source}</span>
        <a href={source.sourceUrl} target="_blank" rel="noreferrer">
          {source.library} {source.version} ↗
        </a>
      </p>
      <div className="wb-icon-grid">
        {filtered.map((name) => (
          <button
            key={name}
            type="button"
            data-ui-tooltip={`${name} · ${iconMetadata[name].source}`}
            aria-pressed={name === selected}
            onClick={() => setSelected(name)}
          >
            <Icon name={name} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      {!filtered.length && <p className="wb-empty">{wbText('noIcons')}</p>}
    </Panel>
  );
}

function SceneGallery() {
  const [draft, setDraft] = useState('');
  const [selection, setSelection] = useState('standard');
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<'ask' | 'auto' | 'full'>('ask');
  const [profile, setProfile] = useState('codex');
  const [previewModel, setPreviewModel] = useState<RuntimeModelSelection>({
    id: 'gpt-5.4',
    reasoningEffort: 'high',
  });
  const favorites = useModelFavorites('ui-workbench');
  const profiles: ChatProfile[] = ['codex', 'pi', 'opencode'].map((kind) => ({
    kind,
    hostId: 'workbench',
    profileId: kind,
    availability: 'ready',
  }));
  const zh = desktopLanguage() === 'zh-CN';
  const custom = [
    {
      id: 'deepseek-v3.2',
      name: 'DeepSeek V3.2',
      vendor: 'deepseek.com',
      source: 'custom' as const,
    },
    { id: 'kimi-k2', name: 'Kimi K2', vendor: 'moonshot.cn', source: 'custom' as const },
  ];
  const company = ['Gemini 3 Pro', 'Claude Sonnet 4.6', 'Claude Haiku 4.5'].flatMap(
    (groupLabel, i) =>
      ['low', 'medium', 'high'].map((levelKey, index) => ({
        id: 'company-' + i + '-' + levelKey,
        name: groupLabel,
        groupLabel,
        groupKey: 'company-' + i,
        source: 'custom' as const,
        catalogSource: { id: 'COMPANY', order: 1 },
        levelKey,
        levelLabel: (zh ? ['标准', '深度', '极致'] : ['Standard', 'Deep', 'Max'])[index]!,
        isDefault: i === 0 && index === 1,
        ...(index === 2
          ? { available: false, unavailableReason: zh ? '额度不足' : 'Quota exceeded' }
          : i === 1
            ? { budgetLabel: zh ? '剩余 36%' : '36% left' }
            : { consumptionLabel: index + 1 + (zh ? 'x 消耗' : 'x usage') }),
      })),
  );
  const native = [
    'GPT-5.4',
    'GPT-5.3 Codex',
    'GPT-5.4 mini',
    'GPT-5.2',
    'GPT-5.2 Codex',
    'GPT-5.1 Codex Max',
  ].map((name, index) => ({
    id: name.toLowerCase().replaceAll(' ', '-'),
    name,
    source: 'native' as const,
    catalogSource: { id: 'NATIVE', label: zh ? 'Codex 原生模型' : 'Codex native models', order: 0 },
    isDefault: index === 0,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'medium',
  }));
  const catalogs = new Map(
    profiles.map(({ kind }) => [
      kind,
      {
        profileId: kind,
        loading: false,
        items:
          kind === 'codex'
            ? [...native, ...company, ...custom]
            : [
                {
                  id: 'preview',
                  name: kind === 'pi' ? 'Pi Pro' : 'OpenCode Zen',
                  source: 'native' as const,
                },
                ...custom,
              ],
      },
    ]),
  );
  const permissions = {
    ask: {
      name: t('desktop.chat.requestApproval'),
      hint: t('desktop.chat.requestApprovalHint'),
      icon: 'shield',
    },
    auto: {
      name: t('desktop.chat.approveForMe'),
      hint: t('desktop.chat.approveForMeHint'),
      icon: 'shield-check',
    },
    full: {
      name: t('desktop.chat.fullAccess'),
      hint: t('desktop.chat.fullAccessHint'),
      icon: 'shield-alert',
    },
  } as const;
  return (
    <>
      <Panel title={wbText('responsiveControls')} source=".runs-tabs">
        <ResponsiveControlSamples />
      </Panel>
      <Panel title={wbText('composer')} source=".composer / PermissionMenu / ModelPicker">
        <div className="wb-chat-fragment">
          <div className="message-group user">
            <div className="bubble user">
              <UserMessageText text={wbText('sceneUserMessage')} />
            </div>
          </div>
          <div className="message-group user">
            <div className="bubble user">
              <UserMessageText text={wbText('sceneUserMessageMultiline')} />
            </div>
          </div>
          <div className="bubble assistant">
            <MessageMarkdown text={wbText('scenePreview')} assistantMessage />
          </div>
          <div className="composer">
            <div className="composer-input-row">
              <textarea
                aria-label={wbText('composerPlaceholder')}
                placeholder={wbText('composerPlaceholder')}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </div>
            <div className="wb-composer-footer">
              <button
                type="button"
                className="icon-button composer-add"
                aria-label={wbText('add')}
                data-ui-tooltip={wbText('add')}
                onClick={ignore}
              >
                <Icon name="plus" />
              </button>
              <PermissionMenu
                label={t('desktop.chat.permission', { mode: permissions[permission].name })}
                icon={permissions[permission].icon}
                danger={permission === 'full'}
                busy={false}
                disabled={false}
                onOpen={ignore}
              >
                {(close) =>
                  (['ask', 'auto', 'full'] as const).map((level) => (
                    <button
                      key={level}
                      type="button"
                      role="menuitemradio"
                      aria-checked={permission === level}
                      className={level === 'full' ? 'danger' : ''}
                      onClick={() => {
                        setPermission(level);
                        close();
                      }}
                    >
                      <Icon name={permissions[level].icon} />
                      <strong>{permissions[level].name}</strong>
                      <span>{permissions[level].hint}</span>
                    </button>
                  ))
                }
              </PermissionMenu>
              <div className="composer-primary-actions">
                <div className="composer-model">
                  <ModelPicker
                    profiles={profiles}
                    profileId={profile}
                    kind={profile}
                    catalogs={catalogs}
                    loadCatalog={ignore}
                    loadProfiles={ignore}
                    selected={previewModel}
                    favorites={favorites}
                    scope="main"
                    placeholder={wbText('model')}
                    label={wbText('model')}
                    disabled={false}
                    busy={false}
                    onSelectExecution={(patch) => {
                      if (patch.profileId !== profile) setPermission('ask');
                      setProfile(patch.profileId);
                      if (patch.model) setPreviewModel(patch.model);
                    }}
                    onSettings={ignore}
                  />
                </div>
                <button
                  type="button"
                  className="send icon-button"
                  disabled={!draft.trim()}
                  aria-label={wbText('send')}
                >
                  <Icon name="arrow" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </Panel>
      <Panel title={wbText('form')} source=".decision-fields / SettingsListRow / UiSelect">
        <div className="wb-settings-fragment">
          <div>
            <h3>{wbText('formTitle')}</h3>
            <p>{wbText('formHint')}</p>
          </div>
          <div className="decision-fields">
            <label>
              {wbText('inputLabel')}
              <input defaultValue={wbText('nameValue')} />
            </label>
            <UiSelect
              label={wbText('optionLabel')}
              value={selection}
              onChange={setSelection}
              options={[
                { value: 'standard', label: wbText('optionOne') },
                { value: 'compact', label: wbText('optionTwo') },
              ]}
            />
            <label>
              {wbText('note')}
              <textarea placeholder={wbText('notePlaceholder')} rows={3} />
            </label>
          </div>
          <SettingsListRow
            name={wbText('sceneTitle')}
            logo="/source-codex.png"
            description={wbText('scenePreview')}
            status={wbText('online')}
            ready
            onOpen={() => setOpen(true)}
          />
        </div>
      </Panel>
      {open && (
        <Drawer title={wbText('sceneTitle')} onClose={() => setOpen(false)}>
          <p>{wbText('scenePreview')}</p>
        </Drawer>
      )}
    </>
  );
}

export function StyleWorkbench() {
  const state = useWorkbenchTheme();
  const [active, setActive] = useState<(typeof sections)[number]>('foundation');
  useEffect(() => {
    const previous = document.title;
    document.title = `${wbText('title')} · hi harness`;
    return () => {
      document.title = previous;
    };
  }, []);
  function navigate(section: (typeof sections)[number]) {
    setActive(section);
    document.getElementById(`wb-${section}`)?.scrollIntoView({ behavior: 'auto', block: 'start' });
  }
  return (
    <div className="ui-workbench">
      <header className="wb-header">
        <div className="wb-brand">
          <span className="wb-logo">
            <Icon name="sliders" />
          </span>
          <div>
            <strong>
              {wbText('title')}
              <small>{wbText('development')}</small>
            </strong>
            <p>{wbText('subtitle')}</p>
          </div>
        </div>
        <div className="wb-header-actions">
          <div className="wb-theme-mode" data-ui-tooltip={wbText('previewModeHint')}>
            <UiSwitch
              id="wb-preview-theme-toggle"
              size="sm"
              checked={state.mode === 'dark'}
              aria-label={wbText('darkMode')}
              onClick={() => state.setMode(state.mode === 'dark' ? 'light' : 'dark')}
            >
              {wbText('darkMode')}
            </UiSwitch>
          </div>
          <label className="wb-reset" style={{ position: 'relative', overflow: 'hidden' }}>
            {t('skin.import')}
            <input
              type="file"
              accept=".zip,.json"
              aria-label={t('skin.import')}
              style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
              disabled={state.loading || state.saving}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void state.importPackage(file);
              }}
            />
          </label>
          <button
            type="button"
            className="wb-reset"
            disabled={state.loading || state.saving}
            onClick={() => void state.exportPackage()}
          >
            {t('skin.export')}
          </button>
          <span className={`wb-save-state ${state.changed ? 'is-dirty' : ''}`}>
            <i />
            {state.pluginName ??
              (state.changed ? `${state.changed} ${wbText('changes')}` : wbText('unchanged'))}
          </span>
          <button
            type="button"
            className="wb-reset"
            disabled={(!state.changed && !state.pluginName) || state.saving}
            data-ui-tooltip={wbText('resetHint')}
            onClick={state.reset}
          >
            <Icon name="reset" />
            {wbText('reset')}
          </button>
          <button
            type="button"
            className="wb-save"
            disabled={!state.canSave || !state.changed || state.saving || state.loading}
            onClick={() => void state.save()}
          >
            {state.saving ? wbText('saving') : wbText('save')}
          </button>
        </div>
      </header>
      <div className="wb-layout">
        <nav className="wb-navigation" aria-label={wbText('title')}>
          <span className="wb-nav-label">FOUNDATIONS</span>
          {sections.map((section, index) => (
            <button
              key={section}
              type="button"
              aria-current={active === section ? 'true' : undefined}
              onClick={() => navigate(section)}
            >
              <Icon name={sectionIcons[section]} />
              <span>{wbText(section)}</span>
              <small>0{index + 1}</small>
            </button>
          ))}
          <div className="wb-nav-footer">
            <span>HeroUI 3.2.8</span>
            <a
              href="https://heroui.com/en/docs/react/components/search-field"
              target="_blank"
              rel="noreferrer"
            >
              {wbText('heroReference')} ↗
            </a>
            <a href="https://preview.gravity-ui.com/icons/" target="_blank" rel="noreferrer">
              Gravity UI Icons ↗
            </a>
          </div>
        </nav>
        <main className="wb-content">
          {state.error ? (
            <FeedbackToast
              tone="danger"
              action={{ children: wbText('retry'), onPress: state.refresh }}
            >
              {state.error}
            </FeedbackToast>
          ) : state.notice ? (
            <FeedbackToast>{state.notice}</FeedbackToast>
          ) : (
            state.loading && (
              <div className="wb-notice" role="status">
                {wbText('loading')}
              </div>
            )
          )}
          <div className="wb-intro">
            <span className="wb-eyebrow">PRODUCT FOUNDATIONS</span>
            <h1>{wbText('preview')}</h1>
            <p>{wbText('sourceNote')}</p>
            <div className="wb-counts">
              <span>
                {Object.keys(state.theme.colors).length} <small>{wbText('colors')}</small>
              </span>
              <span>
                {Object.keys(state.theme.metrics).length} <small>{wbText('parameters')}</small>
              </span>
              <span>
                {iconNames.length} <small>{wbText('icons')}</small>
              </span>
            </div>
          </div>
          <section id="wb-foundation">
            <div className="wb-section-title">
              <span>01</span>
              <div>
                <h2>{wbText('foundation')}</h2>
                <p>{wbText('foundationHint')}</p>
              </div>
            </div>
            <Foundations state={state} />
          </section>
          <section id="wb-components">
            <div className="wb-section-title">
              <span>02</span>
              <div>
                <h2>{wbText('components')}</h2>
                <p>{wbText('componentHint')}</p>
              </div>
            </div>
            <ComponentGallery />
          </section>
          <section id="wb-scenes">
            <div className="wb-section-title">
              <span>03</span>
              <div>
                <h2>{wbText('scenes')}</h2>
                <p>{wbText('sceneHint')}</p>
              </div>
            </div>
            <SceneGallery />
          </section>
          <section id="wb-pages">
            <div className="wb-section-title">
              <span>04</span>
              <div>
                <h2>{wbText('pages')}</h2>
                <p>{wbText('pagesHint')}</p>
              </div>
            </div>
            <PagesGallery
              theme={state.theme}
              colorMode={state.mode}
              onColorModeChange={state.setMode}
            />
          </section>
          <section id="wb-icons">
            <div className="wb-section-title">
              <span>05</span>
              <div>
                <h2>{wbText('icons')}</h2>
                <p>{wbText('iconHint')}</p>
              </div>
            </div>
            <Panel id="wb-idea-glow" title={wbText('topicIcons')}>
              <TopicIconGuidelines theme={state.theme} />
            </Panel>
            <IconGallery />
          </section>
          <footer className="wb-page-footer">
            <Icon name="link" />
            {wbText('sourceNote')}
          </footer>
        </main>
        <Inspector state={state} />
      </div>
    </div>
  );
}
