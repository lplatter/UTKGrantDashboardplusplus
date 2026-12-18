"""Exercise navigation against the tab/panel IDs declared by the actual page."""
from html.parser import HTMLParser
from pathlib import Path
import json
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parent.parent


class Tabs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.buttons, self.panels = [], []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get('role') == 'tab':
            self.buttons.append(attrs)
        if attrs.get('role') == 'tabpanel':
            self.panels.append(attrs)


@unittest.skipUnless(shutil.which('node'), 'Node is needed for navigation checks')
class Navigation(unittest.TestCase):
    def test_views_keyboard_history_and_retained_form_state(self):
        markup = Tabs()
        markup.feed((ROOT / 'static/index.html').read_text())
        self.assertEqual(len(markup.buttons), 9)
        self.assertEqual(len(markup.panels), 9)
        for button in markup.buttons:
            panel = next(p for p in markup.panels if p['id'] == button['aria-controls'])
            self.assertEqual(panel['aria-labelledby'], button['id'])
            self.assertEqual(panel['data-view'], button['data-view'])
        script = r"""
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const root = process.argv[1], markup = JSON.parse(process.argv[2]);
function session(hash) {
  const events = {};
  const element = (attrs) => ({attrs: {...attrs}, dataset: {view: attrs['data-view']},
    events: {}, hidden: 'hidden' in attrs, tabIndex: Number(attrs.tabindex),
    setAttribute(k,v) {this.attrs[k]=v;},
    addEventListener(k,handler) {this.events[k]=handler;},
    focus() {this.focused=true;}, scrollIntoView() {},
  });
  const buttons = markup.buttons.map(element), panels = markup.panels.map(element);
  const location = {hash, pathname:'/', search:'?pi=Example'};
  const context = vm.createContext({location,
    document: {querySelectorAll: selector => selector.includes('tab"]') ? buttons : panels},
    window: {addEventListener: (name,fn) => {events[name]=fn;}},
    history: {replaceState: (_,__,url) => {location.hash='#'+url.split('#')[1];
      assert(url.startsWith('/?pi=Example#'));}},
  });
  vm.runInContext(fs.readFileSync(root+'/static/tabs.js','utf8'),context);
  const tabs = vm.runInContext('DashboardTabs',context);
  tabs.init();
  const selected = () => buttons.find(b=>b.attrs['aria-selected']==='true').dataset.view;
  const check = key => {
    assert.equal(selected(),key);
    assert.deepEqual(panels.filter(p=>!p.hidden).map(p=>p.dataset.view),[key]);
    assert.deepEqual(buttons.filter(b=>b.tabIndex===0).map(b=>b.dataset.view),[key]);
  };
  return {tabs,buttons,panels,location,events,check};
}
let s = session('');
s.tabs.defaultView(false); s.check('imports');
s.tabs.open('budget'); s.check('budget');
s.tabs.open('monthly-review'); s.check('monthly-review');
s.tabs.open('people'); s.check('people');
// Switching visibility must not replace form controls, including unsaved edits.
const panel = s.panels.find(p=>p.dataset.view==='people');
panel.salaryInput = {value:'1234'};
s.tabs.open('forecast'); s.tabs.open('people');
assert.equal(panel.salaryInput.value,'1234');
s.buttons[2].events.keydown({key:'End',preventDefault(){}}); s.check('imports');
assert(s.buttons.at(-1).focused);
s.buttons.at(-1).events.keydown({key:'ArrowRight',preventDefault(){}}); s.check('overview');
s.buttons[0].events.keydown({key:'ArrowLeft',preventDefault(){}}); s.check('imports');
s.buttons.at(-1).events.keydown({key:'Home',preventDefault(){}}); s.check('overview');
s.buttons[3].events.click(); s.check('forecast');
// Back/Forward and manually edited links use the same hashchange path.
s.location.hash='#transactions'; s.events.hashchange(); s.check('transactions');
s.location.hash='#unknown'; s.events.hashchange(); s.check('overview');
s = session('#reconciliation'); s.tabs.defaultView(false); s.check('reconciliation');
s = session(''); s.tabs.defaultView(true); s.check('overview');
console.log('Tab navigation, accessibility state, defaults, and form retention passed');
"""
        result = subprocess.run(['node', '-e', script, str(ROOT), json.dumps({
            'buttons': markup.buttons, 'panels': markup.panels,
        })], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
