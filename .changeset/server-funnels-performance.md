---
"@pixelfree/server": minor
---

New in the dashboard and its API:

- **Delete a user's data**: one button, or `POST /dashboard/api/erase`. Removes their visits and exact taps, also from cold storage. Daily totals stay.
- **Funnel**: pick pages and events as steps, see how many users reach each one and where the others stop.
- **Performance**: app start, network calls, slow frames and errors, from users who share diagnostics.
- **CSV downloads** of days, pages, items and buttons.

Fixed: "User flow" and the view of a single page failed to load for a page where visits start.
