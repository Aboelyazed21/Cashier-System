# Min el-Ibra lel-Sarookh — point of sale and inventory for a hardware shop

An offline point-of-sale and inventory system that runs a hardware shop on one Windows machine, with a browser build that needs no server at all. The interface is Arabic and right-to-left; every price, stock movement and receipt is stored in a local SQLite file on the shop's own computer.

[العربية](README.ar.md)

**Browser build (installs as an app):** https://aboelyazed21.github.io/Cashier-System/

## Screenshots

| | |
| --- | --- |
| ![Cashier screen](docs/screenshots/cashier.png) | ![Dashboard](docs/screenshots/dashboard.png) |
| The cashier screen: product grid, search by name, SKU or barcode, and the invoice panel | The dashboard: today's sales, cashbox, receivables, low stock and the audit trail |

| | |
| --- | --- |
| ![Invoices](docs/screenshots/invoices.png) | ![Reports](docs/screenshots/reports.png) |
| Invoices, with reprint and cancel-with-reason | Reports |

## Signing in

The seed creates two accounts, `manager@hamada.app` (shop manager) and `cashier@hamada.app` (cashier), with **bcrypt hashes only**. The shop's real passwords live in the owner's vault and are deliberately not in this repository, so there is no public demo login. On a fresh clone, set the password you want once:

```bash
npm run set-password -- manager@hamada.app "your password"
npm run set-password -- cashier@hamada.app "your password"
npm start
```

The published browser build is the same application on seeded demo data, and it needs the same one-time password step, which is why it opens on a login screen rather than straight into the shop.

## What it does

- **Products and stock:** categories, subcategories, units, purchase and retail prices, product images, minimum stock, storage location, weighted-average cost, damage and loss adjustments, stocktake with variance.
- **Cashier screen:** search by name, SKU or barcode; hold and resume invoices; discounts within a limit; cash or credit payment; confirm with or without printing.
- **Invoices:** view, reprint, and cancel with a reason, which restocks the items and reverses the cashbox and the customer balance in the same transaction.
- **Purchases and suppliers:** purchase invoices, supplier payments, purchase returns.
- **Sales returns:** per line, restock or mark damaged, refund to cash, card or the customer's balance.
- **Customers:** credit limits, balances, payments.
- **Shifts and cash:** open and close a shift, counted cash, withdrawals and deposits, cashbox movements, expenses.
- **Audit log:** every write records who did it and when.
- **Two roles only:** shop manager and cashier. The manager's own password is required to approve a discount above the limit, to exceed a credit limit, to cancel an invoice and to approve a stocktake.

## Two builds, one codebase

| Build | How it runs | Data |
| --- | --- | --- |
| Desktop | Electron, `npm start` | `better-sqlite3` file in the app's data folder |
| Browser (PWA) | `npm run build:web`, then open the built `dist/` | SQLite compiled to WebAssembly (`sql.js`), persisted in IndexedDB, works offline after the first load |

## Run it

```bash
npm install          # rebuilds better-sqlite3 for Electron
npm run set-password -- manager@hamada.app "your password"
npm start            # desktop app
```

If the native module fails to build:

```bash
npx electron-rebuild -f -w better-sqlite3
```

Browser build:

```bash
npm run build:web
npm run serve:web    # http://localhost:4180
```

The database is created on first run with demo products, customers and settings, so the app opens on a working shop once you have set a password.

## Tests

```bash
npm test
```

Five tests on a throwaway database: a cash sale reduces stock by the quantity sold, a sale beyond available stock is refused, a credit sale without a customer is refused, a discount above the shop limit asks for the manager password, and a sale return restocks the item and writes its stock movement.

## Layout

```text
src/
  main.js        Electron main process, window and IPC
  preload.js     the only bridge exposed to the renderer
  handlers.js    IPC handlers, one per use case
  services.js    business logic: products, invoices, returns, purchases, shifts
  finance.js     cashbox, expenses, customer payments, reports
  db.js          schema, migrations, accounts, seed
  schema.sql     29 tables
renderer/        the Arabic RTL interface
web/             the browser build: shims, service worker, PWA manifest
scripts/         build-web.js
test/            node:test suite
```

## What is not finished

- Thermal printing on a real 80 mm receipt printer: the CSS is sized for it, but no physical printer has been tested.
- An external barcode scanner as a device: the cashier screen accepts barcode input from the keyboard.
- More than one machine on the same network: the desktop build is single-machine, and the browser build keeps its data on the device.

## License

MIT, see [LICENSE](LICENSE).
