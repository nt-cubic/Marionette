# Shadow and radius inventory (WP2)

Read-only inventory from `src/styles/**/*.css`. Grouped rows fold rules that
share an identical value; the `file:line` list is the authoritative set of
rules. `selector` is `not found (grouped)` when one row spans several rules and
the selector was not captured by the line grep.

Levels: panel / card / control / overlay / bar / other.

## Box shadows

| file:line | selector | current value | level | note |
|---|---|---|---|---|
| base-chrome.css:58 | not found (grouped) | inset 0 0 0 1px var(--border) | panel | app shell inner line |
| base-chrome.css:188 | not found (grouped) | 0 0 0 3px color-mix(green 24%) | control | green focus ring |
| base-chrome.css:310 | not found (grouped) | inset 0 0 0 1px var(--accent) | panel | selected split pane |
| base-chrome.css:411,416 | not found (grouped) | inset 0 0 0 1px color-mix(accent 35-55%) | overlay | split drop overlays |
| controls.css:153,164,170,179 | not found (grouped) | none | other | explicit resets |
| controls.css:336,454 | not found (grouped) | 0 10px 24px / 0 12px 32px rgba(0,0,0,.1-.18) | overlay | popover/dialog |
| controls.css:821 | not found (grouped) | multi-line | control | focus treatment |
| controls.css:1001,1041,1266,1276,1614,1753,2135,2649,2657,2661 | not found (grouped) | 0 0 0 1-6px color-mix(accent/green) | control | focus/selected rings |
| controls.css:1888 | not found (grouped) | inset 2px 0 0 agent-ink | bar | selected bar |
| controls.css:2210,2310,2456 | not found (grouped) | 0 10px 24-26px / 0 18px 44px rgba(0,0,0,.2-.28) | overlay | menus/popovers |
| controls.css:2530,2556 | not found (grouped) | multi-line rgba(0,0,0,.3) | overlay | layered popover |
| transcript.css:143,168 | not found (grouped) | 0 0 0 2px color-mix(orange/red 25%) | control | warning/error ring |
| transcript.css:188 | not found (grouped) | inset 0 2px 0 agent-ink | bar | card top bar |
| transcript.css:256,315,338,709,732,805 | not found (grouped) | 0 2-12px rgba(0,0,0,.12-.32) | overlay | menus/popovers |
| transcript.css:4069,4247 | not found (grouped) | 0 20px 48px / 0 8px 24px rgba(0,0,0,.35/.18) | overlay | dialogs |
| dialogs.css:636,705 | not found (grouped) | 0 12px 48px / 0 16px 48px rgba(0,0,0,.35-.45) | overlay | dialogs |
| dialogs.css:795 | not found (grouped) | 0 0 0 9999px rgba(0,0,0,.42) | overlay | full-screen scrim |
| dialogs.css:892,904 | not found (grouped) | 0 1px 4px / inset 0 0 0 1px | control | small controls |
| composer-popovers.css:735,978,1487 | not found (grouped) | 0 10px 30px / 0 8px 24px rgba(0,0,0,.08-.35) | overlay | popovers |
| composer-popovers.css:1198 | .project-dialog.model-library-dialog | 0 12px 32px rgba(17,17,19,.10) | overlay | one-line rule |
| composer-popovers.css:1242,1253 | .model-library-dialog__share/source.is-selected | inset 2px 0 0 var(--accent) | bar | selected row |
| composer-popovers.css:1300 | .model-library-dialog__switch i | 0 1px 2px rgba(0,0,0,.2) | control | switch knob |
| composer-popovers.css:1669 | not found (grouped) | 0 0 0 1px var(--accent) | control | selected ring |
| stream-cards.css:445 | not found (grouped) | inset 0 0 0 2px var(--panel-raised) | control | selected card |
| stream-cards.css:763,1352,1893,1920,2322 | not found (grouped) | 0 4-20px rgba(0,0,0,.18-.35) | overlay | popovers/cards |
| stream-cards.css:967,994 | not found (grouped) | 0 4px 12px rgba(0,0,0,.18) | overlay | popovers |
| council.css:1332,1345 | not found (grouped) | 0 0 0 3px accent-soft / red 16% | control | rings |
| browser-page.css:266,392 | not found (grouped) | 0 8px 24px / 0 12px 32px rgb(0 0 0 / 25-30%) | overlay | popover/dialog |
| browser-page.css:679 | not found (grouped) | none | other | reset |
| computer-dialog.css:13 | not found (grouped) | 0 12px 32px rgb(0 0 0 / 30%) | overlay | dialog |
| memo.css:500 | not found (grouped) | inset 0 0 0 1px color-mix(accent 50%) | control | selected memo |
| motion.css:285 | not found (grouped) | inset 0 0 0 agent-ink | control | animated ring |
| project-actions.css:65 | not found (grouped) | inset 2px 0 0 var(--accent) | bar | selected action |
| rail.css:32,43,1441,1451 | not found (grouped) | inset 0 -2px 0 transparent/accent | bar | tab underline |
| rail.css:489,493,498 | not found (grouped) | 0 0 8px 1px glow | control | pulse |
| rail.css:812,1456 | not found (grouped) | inset 0 0 0 1px var(--accent) | panel | selected panel |
| rail.css:843,1022 | not found (grouped) | none | other | reset |
| usage-panel.css:563,583 | not found (grouped) | inset 0 0 0 1px border 55% | control | inset row |
| seen-images/base.css:30 | not found (grouped) | 0 0 0 1px var(--accent) | control | selected thumb |
| seen-images/rail.css:89,99 | not found (grouped) | inset 0 -2px 0 transparent/accent | bar | tab underline |
| usage-v2/base.css:115,125,301,311 | not found (grouped) | inset 0 -2px 0 transparent/accent | bar | tab underline |
| usage-v2/hero.css:164 | not found (grouped) | 0 6px 18px color-mix(text 14%) | card | hero card |
| v2/chrome.css:134 | not found (grouped) | 0 12px 32px rgba(17,17,19,.10) | overlay | popover |
| v2/chrome.css:210,269,294 | not found (grouped) | 0 8px 24px rgba(0,0,0,.08) | overlay | popovers |
| v2/composer.css:265,378 | not found (grouped) | 0 8px 24px rgba(0,0,0,.08) | overlay | composer popovers |
| v2/dialogs.css:99,199 | not found (grouped) | none | other | resets |
| v2/dialogs.css:536,647,856 | not found (grouped) | 0 12px 32px rgba(17,17,19,.10) | overlay | dialogs |
| v2/memo.css:111,165 | not found (grouped) | none | other | resets |
| v2/memo.css:172 | not found (grouped) | inset 3px 0 0 var(--accent) | bar | selected memo |
| v2/pages.css:259 | not found (grouped) | 0 8px 24px rgba(0,0,0,.08) | overlay | popover |
| v2/pages.css:298,424,453 | not found (grouped) | none | other | resets |
| v2/pages.css:498,617 | not found (grouped) | inset 0 0 0 1px border / inset hairlines | panel | table/chrome |
| v2/pages.css:802 | not found (grouped) | inset 0 0 0 1px yellow 60% | control | warning row |
| v2/shelf.css:45,82,96 | not found (grouped) | none | other | resets |
| v2/shelf.css:530 | not found (grouped) | multi-line | overlay | shelf popover |
| v2/shelf.css:549 | not found (grouped) | inset 0 -1px 0 var(--accent) | bar | selected tab |
| v2/usage.css:50 | not found (grouped) | none | other | reset |
| v2/usage.css:260,415 | not found (grouped) | 0 8px 24px rgba(0,0,0,.08) | overlay | popovers |
| v2/transcript.css:17,105,516,543 | not found (grouped) | none | other | resets |
| v2/transcript.css:150 | not found (grouped) | inset 0 0 0 1px var(--accent) | panel | selected pane |
| v2/transcript.css:489,803 | not found (grouped) | 0 0 0 2px / 0 0 0 1px accent | control | focus/selected ring |
| v2/council.css:21,127,208 | not found (grouped) | none | other | resets |

## Literal border-radius

| file:line | selector | current value | level | note |
|---|---|---|---|---|
| base-chrome.css:162 | not found (grouped) | 50% | other | circular dot |
| base-chrome.css:406 | not found (grouped) | 2px | control | small chip |
| base-chrome.css:599 | not found (grouped) | 999px | control | pill |
| controls.css:151,541,1771,1886,2059 | not found (grouped) | 0 | other | square/flush |
| controls.css:210,1342,1356,1489,2254,2628,2703 | not found (grouped) | 999px | control | pills |
| controls.css:234,845,1039,1264,1578,1595,2220,2585,2647,2775,2873,2892 | not found (grouped) | 50% | other | circles/avatars |
| controls.css:265,1779,1850 | not found (grouped) | 6px | card | card/control corners |
| controls.css:286 | not found (grouped) | 5px | control | small control |
| controls.css:1274 | not found (grouped) | 1px | bar | thin bar |
| transcript.css:46,141,328,1177,2129,3857 | not found (grouped) | 50% | other | circles |
| transcript.css:214,1587,2178,2400,2602,3083,3314 | not found (grouped) | 0 | other | square/flush |
| transcript.css:253,313,649,706,802,828,1082,1255,3402,3419,3752,3947 | not found (grouped) | 999px | control | pills |
| transcript.css:1045 | not found (grouped) | 2px | control | chip |
| transcript.css:1680 | not found (grouped) | 1px | bar | thin bar |
| transcript.css:2567 | not found (grouped) | 4px | card | control card |
| transcript.css:2843,2858,4245 | not found (grouped) | 8px | overlay | popover/dialog |
| transcript.css:4285,4305 | not found (grouped) | 6px / 10px | overlay | dialog tiers |
| dialogs.css:95,246,650,887 | not found (grouped) | 50% | other | circles |
| dialogs.css:288,306,569 | not found (grouped) | 999px | control | pills |
| dialogs.css:515 | not found (grouped) | 8px | overlay | dialog section |
| dialogs.css:809 | not found (grouped) | 1px | bar | thin bar |
| composer-popovers.css:50,260,444,788,871,1300,1304 | not found (grouped) | 50% | other | circles/dots |
| composer-popovers.css:359,1559,1567 | not found (grouped) | 2px | control | small chips |
| composer-popovers.css:704 | not found (grouped) | 0 0 6px 6px | overlay | popover bottom |
| composer-popovers.css:733 | not found (grouped) | 10px | overlay | popover |
| composer-popovers.css:772 | not found (grouped) | 999px | control | pill |
| composer-popovers.css:815,832 | not found (grouped) | 6px | card | card corners |
| composer-popovers.css:1077,1084 | not found (grouped) | 3px | control | small control |
| composer-popovers.css:1298 | .model-library-dialog__switch | 9px | control | switch track |
| composer-popovers.css:1324 | .model-library-dialog__win i | 1px | bar | meter |
| stream-cards.css:130,222,361,435,468,962,989,1140,1230,1276 | not found (grouped) | 999px | control | pills |
| stream-cards.css:322,1309,2285 | not found (grouped) | 0 | other | square/flush |
| stream-cards.css:344,864 | not found (grouped) | 4px | card | card corners |
| stream-cards.css:439 | not found (grouped) | 3px | control | small control |
| stream-cards.css:974 | not found (grouped) | 50% | other | circle |
| stream-cards.css:1157,1180,1214 | not found (grouped) | 8px | overlay | popovers |
| stream-cards.css:1500 | not found (grouped) | 0 2px 2px 0 | card | card edge |
| stream-cards.css:1608 | not found (grouped) | 1px | bar | thin bar |
| stream-cards.css:2533 | not found (grouped) | 6px | card | card |
| council.css:352,475,512,1293,1375,1511 | not found (grouped) | 50% | other | circles |
| council.css:613,639 | not found (grouped) | 0 | other | flush |
| council.css:1428 | not found (grouped) | 999px | control | pill |
| council.css:1637,1650 | not found (grouped) | 6px | card | card |
| browser-page.css:49,224 | not found (grouped) | 8px | card | cards |
| browser-page.css:116 | not found (grouped) | 50% | other | dot |
| browser-page.css:263,275 | not found (grouped) | 10px / 7px | overlay | popover tiers |
| browser-page.css:389 | not found (grouped) | 12px | overlay | dialog |
| cheap-text.css:22 | not found (grouped) | 0 | other | flush |
| chief.css:476,525 | not found (grouped) | 0 | other | flush |
| chief.css:1178 | not found (grouped) | 2px 0 0 2px | control | left chip |
| computer-dialog.css:10,39,80 | not found (grouped) | 12px / 10px | overlay | dialog tiers |
| computer-dialog.css:149 | not found (grouped) | 8px | card | section |
| doc-page.css:74,88 | not found (grouped) | 50% / 8px | other/card | dot/card |
| memo.css:124,200 | not found (grouped) | 999px | control | pills |
| memo.css:157,284 | not found (grouped) | 8px | card | cards |
| memo.css:411,426 | not found (grouped) | 6px / 4px | card/control | card and chip |
| rail.css:560 | not found (grouped) | 1px | bar | thin bar |
| rail.css:706,773,841,889,974,1020,1057,1117 | not found (grouped) | 0 | other | flush rails |
| staff-chat.css:61,200 | not found (grouped) | 50% | other | avatars |
| staff-chat.css:318 | not found (grouped) | 0 var(--radius) var(--radius) 0 | card | attached card |
| usage-panel.css:313,557,578,651 | not found (grouped) | 2px | control | meters |
| usage-panel.css:487,499 | not found (grouped) | 1px | bar | bars |
| usage-panel.css:590 | not found (grouped) | 3px | control | small control |
| seen-images/base.css:72 | not found (grouped) | 2px | control | thumb |
| seen-images/viewer.css:53,224 | not found (grouped) | 1px / 3px | bar/control | viewer chrome |
| usage-v2/activity.css:57,64 | not found (grouped) | 1px | bar | lane bars |
| usage-v2/activity.css:147,210 | not found (grouped) | 2px | control | bars |
| usage-v2/base.css:133,167,242 | not found (grouped) | 2px / 1px | control/bar | meters |
| usage-v2/base.css:340,503,582,616 | not found (grouped) | 3px | control | selects/badges |
| usage-v2/hero.css:412,546 | not found (grouped) | 2px | control | meter |
| usage-v2/where.css:43,135,161 | not found (grouped) | 2px | control | bars |
| usage-v2/sessions.css:30 | not found (grouped) | 1px | bar | bar |
| usage-v2/sessions.css:140,166,282,341,371,440 | not found (grouped) | 3px | control | badges/buttons |
| v2/composer.css:11,365 | not found (grouped) | 0 | other | flush |
| v2/council.css:20,126,254 | not found (grouped) | 0 / 50% | other | flush/circle |
| v2/dialogs.css:97,163,196,238,282,317,402,450,519,686,704,728,930,1147,1214,1302,1390 | not found (grouped) | 0 | other | v2 square language |
| v2/dialogs.css:289 | not found (grouped) | 50% | other | circle |
| v2/memo.css:20,79,426 | not found (grouped) | 0 | other | flush |
| v2/pages.css:135,204,276,696 | not found (grouped) | 0 | other | flush |
| v2/pages.css:284,795 | not found (grouped) | 2px / 0 0 radius radius | control | tabs/chip |
| v2/shelf.css:43,80,219,243,308,336,505 | not found (grouped) | 0 | other | flush |
| v2/transcript.css:144,268,290,414,444,531 | not found (grouped) | 0 | other | flush |
| v2/transcript.css:252 | not found (grouped) | 1px | bar | bar |
| v2/transcript.css:630 | not found (grouped) | 0 var(--radius) var(--radius) 0 | card | attached card |
| v2/usage.css:229,234 | not found (grouped) | 1px | bar | bars |
| v2/usage.css:249,365,394,480 | not found (grouped) | 2px | control | meters |
