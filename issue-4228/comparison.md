# Keyboard cursor live-region comparison

These values are from Playwright accessibility snapshots of the actual Chromium viewer. The same PDF page was 2,448 CSS pixels wide at 4× zoom in both runs. Each ArrowRight press moved the cursor by 5 CSS pixels.

## en

| Action | Before | After |
| --- | --- | --- |
| Initial | 13% across, 10% down | 12.6% across, 10.1% down |
| ArrowRight 1 | 13% across, 10% down | 12.8% across, 10.1% down |
| ArrowRight 2 | 13% across, 10% down | 13.1% across, 10.1% down |
| ArrowRight 3 | 13% across, 10% down | 13.3% across, 10.1% down |
| At left edge | 0% across, 10% down | 0% across, 10.1% down |
| ArrowLeft blocked | 0% across, 10% down | Page edge |
| ArrowRight from edge | 0% across, 10% down | 0.2% across, 10.1% down |

## ko

| Action | Before | After |
| --- | --- | --- |
| Initial | 가로 13%, 세로 10% | 가로 12.6%, 세로 10.1% |
| ArrowRight 1 | 가로 13%, 세로 10% | 가로 12.8%, 세로 10.1% |
| ArrowRight 2 | 가로 13%, 세로 10% | 가로 13.1%, 세로 10.1% |
| ArrowRight 3 | 가로 13%, 세로 10% | 가로 13.3%, 세로 10.1% |
| At left edge | 가로 0%, 세로 10% | 가로 0%, 세로 10.1% |
| ArrowLeft blocked | 가로 0%, 세로 10% | 페이지 경계 |
| ArrowRight from edge | 가로 0%, 세로 10% | 가로 0.2%, 세로 10.1% |
