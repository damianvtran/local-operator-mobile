### BEFORE

| # | arrived (UTC) | acked (UTC) | command_id | text | op | status | overlaps prior send? |
|---|---|---|---|---|---|---|---|
| 1 | 20:04:22.326 | 20:04:24.486 | `2cdf00b3` | First QA message | prompt | 200 | n/a |
| 2 | 20:04:26.592 | 20:04:26.593 | `dd1d2397` | Second QA message | prompt | 200 | NO (arrived after prior ack) |

admissions=2, distinct ids=2

### AFTER

| # | arrived (UTC) | acked (UTC) | command_id | text | op | status | overlaps prior send? |
|---|---|---|---|---|---|---|---|
| 1 | 20:20:52.678 | 20:20:56.042 | `a4282c92` | First QA message | prompt | 200 | n/a |
| 2 | 20:20:56.079 | 20:20:56.080 | `03c6041f` | Second QA message | prompt | 200 | NO (arrived after prior ack) |

admissions=2, distinct ids=2
