# Design audit: Unslop and Hallmark

24 Dec 2026. Audit only: no screen design was changed.

**How it was done.** Hallmark's linter read the source of both apps. Unslop's checklist was then applied to screens running on fake data.
Viewed: customer Home, Cart, Orders, Login; admin Dashboard, Invoicing, App Orders, PNB Statement, Login.
Not viewed: customer Profile, Search, product and order detail; the other admin screens; festival themes; dark and glass themes.

## Verdict

- **Customer app: moderate.** Layout and flow are sound and should stay. Color, text size and touch size need work.
- **Admin: light on working screens, heavy on the Dashboard.** Invoicing and App Orders are plain and usable. Polish them, do not redesign.

## Bugs found while auditing (fix before styling)

1. **Cart badges disagree.** With 2 products in the cart, the top badge on Home says 42 (pieces) and the bottom one says 2 (products). `app/src/pages/Home.tsx:231`, `app/src/components/BottomNav.tsx:22`
2. **A failed load looks like an empty shop.** If the server cannot be reached, Home says "No products found", because the error is swallowed. `app/src/pages/Home.tsx:293`
3. **No error screen in either app.** One unexpected server reply blanks the whole page.

## Customer app

Linter: 170 failures, 28 warnings in 37 files. 111 of the failures are hard-coded colors.

| Finding | Where | Fix |
|---|---|---|
| 53 of 76 text items on Home are under 12px, down to 8.5px | `Home.tsx` | 12px minimum, 14px for names and prices |
| 16 of 26 controls on Home are smaller than 44px | `Home.tsx`, `Cart.tsx` steppers | 44px touch area |
| No single brand color: purple banner, orange, green, blue and pink cards, blue nav, green cart pill, purple prices, black Place Order | `Layout.tsx:48`, `Home.tsx:26`, `Cart.tsx` | One accent; card colors become neutral |
| Card color follows position in the list, so it means nothing | `Home.tsx:26` (`PALS`) | Remove |
| 13 emoji used as icons | `OrderTracker`, `WelcomeSplash`, `Home2` | Lucide icons, already installed |
| Looping nav beam and banner shine, no reduced-motion rule | `BottomNav.tsx`, `index.css` | Make static; respect the phone setting |
| 21 uses of `transition-all` | mostly `ProductPage`, `Login`, `ChangePassword` | Name the property |

## Admin

Linter: 1,139 failures, 90 reflex notes, 225 warnings in 221 files. 590 failures are hard-coded colors, 210 of them in the WhatsApp inbox and 162 in the Obsidian theme.

| Finding | Where | Fix |
|---|---|---|
| Dashboard opens with 13 colored KPI switches, so the numbers start halfway down | `KpiBoard.tsx` | Move switches behind a "Customize" button |
| Purple-to-blue header banner | `KpiBoard.tsx:258` | Plain page title |
| Every KPI has its own color, so none stands out | `KpiBoard.tsx` | Neutral cards; color only for good, bad, due |
| 77 emoji icons, 20 of them in attendance | `AdminAttendance.tsx`, `DaySummaryPanel.tsx`, `ThemeContext.tsx` | One icon set |
| 209 icons with no label or hidden marker for screen readers | across the app, 24 in `WhatsAppInbox.tsx` | Label or hide |
| 128 spaced capital labels, mostly table headers | `NewPurchase.tsx`, `ItemWiseStockRegister.tsx` | Sentence case |
| Credit/Cash switch has a red glossy knob that looks like an error | Invoicing | Two-option selector |
| Collapsed sidebar shows two identical document icons | `AppSidebar.tsx` | Distinct icons |
| Page title still says "FMCG Vite Admin Template" | `Invoicing.tsx`, `EditInvoicing.tsx` | Real name |

## Linter findings to ignore

- "No Hallmark stamp": only applies to pages Hallmark built.
- Pure white backgrounds and dashes in text: taste, not defects.
- Colors in print layouts: leave these alone.

## Proposed direction (needs your OK)

- **Product.** Ordering and billing for a distributor and the kirana shops it supplies.
- **Character.** Quick, plain-spoken, trustworthy.
- **World.** Shop shelves, cartons and the bill book.
- **Moments.** Real product photos in the customer app; the day's sales and dues in admin.
- **Signature.** Quantities always written the trade way, such as "2 box + 6 pcs".
- **Accent.** Green, already used on login and the cart button.

## Suggested order

1. The three bugs above.
2. Customer app: color tokens, text size, touch size.
3. Admin Dashboard.
4. Admin icons, labels and table headers.

---
Audit method from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (CC BY 4.0) and [Hallmark](https://github.com/nutlope/hallmark) (MIT).
