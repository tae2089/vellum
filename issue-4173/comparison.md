### IFC property page text

The viewer loaded a synthetic IFC4 document with these two properties.

```text
#1=IFCPROPERTYSINGLEVALUE('IFCLABEL(fake)','IFCTEXT(other)',IFCLABEL('real'),$);
#2=IFCPROPERTYSINGLEVALUE('Status','IFCLABEL(missing)',$,$);
```

| Property name | Before | After |
| --- | --- | --- |
| `IFCLABEL(fake)` | `fake` | `real` |
| `Status` | `missing` | Empty value |

The comparison uses `getPageText(0)` after loading the fixture through the Web Component. Chromium verified the baseline and corrected outputs. Chromium, Firefox, and WebKit passed the corrected regression.
