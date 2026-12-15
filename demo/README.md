# Demo assets

Sample documents used for demos, screenshots, and the recorded walkthrough
(`/home/factory-user/mockups/counterpart-demo.mp4`). Fictional but realistic:
a Boxford Partners sell-side advisory engagement letter (2 pages, with
signature and countersignature blocks on page 2) and its Exhibit A fee
schedule (1 page).

- `engagement-letter.html` / `exhibit-a.html` — print-ready sources
- `engagement-letter.pdf` / `exhibit-a.pdf` — rendered output

Regenerate after editing (prints via headless Chrome):

```sh
google-chrome --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf=demo/engagement-letter.pdf file:///absolute/path/to/demo/engagement-letter.html
google-chrome --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf=demo/exhibit-a.pdf file:///absolute/path/to/demo/exhibit-a.html
```

All names, companies, addresses, and amounts are invented for demonstration.
