### IFC property at a custom string limit

The public browser SDK parsed this synthetic STEP property with each limit.

```text
#3=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('😀'),$);
```

| Limit in UTF-16 units | Before | After | Parse status |
| --- | --- | --- | --- |
| 0 | Empty | Empty | Partial |
| 1 | Lone high surrogate `U+D83D` | Empty | Partial |
| 2 | 😀 | 😀 | Complete |

Chromium, Firefox, and WebKit verified both revisions.
