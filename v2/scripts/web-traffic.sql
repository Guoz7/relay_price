-- Beijing days, one anonymous browser per day. No cross-day identity.
-- This is same-day conversion among observed visitors, not KV account totals.
WITH daily AS (
  SELECT day,visitor,sum(event='view') AS pv,max(event='signup') AS signup
  FROM web_traffic WHERE production=1 AND day>=date('now','+8 hours','-29 days')
  GROUP BY day,visitor
)
SELECT day,sum(pv) AS pv,sum(pv>0) AS uv,sum(signup AND pv>0) AS signup_uv,
       round(100.0*sum(signup AND pv>0)/nullif(sum(pv>0),0),2) AS signup_pct,
       sum(signup AND pv=0) AS unmatched_signup_uv
FROM daily GROUP BY day ORDER BY day DESC;
-- Source of the first observed page per visitor per day. No affiliate attribution.
WITH first_view AS (
 SELECT day,source,page,row_number() OVER (PARTITION BY day,visitor ORDER BY id) AS rn
 FROM web_traffic WHERE production=1 AND event='view' AND day>=date('now','+8 hours','-29 days')
)
SELECT day,source,page,count(*) AS uv FROM first_view WHERE rn=1
GROUP BY day,source,page ORDER BY day DESC,uv DESC;
