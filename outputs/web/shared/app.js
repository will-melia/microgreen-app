// The product's name, price and limits, in one place for the server and the pages. Change them here.
export const APP_NAME = 'Curriott Hill Farm'

export const PRICE_GBP_MONTH = 19

// The free trial: no time limit and no card. It ends by use.
export const TRIAL = { trays: 300, orders: 100, aiPencePerWeek: 100 }
export const TRIAL_WARN = { trays: 240, orders: 80 }
export const HISTORY_ORDERS_FREE = 50          // orders dated before sign-up (a farm bringing its records in) do not use the trial
export const PAID_AI_PENCE_PER_MONTH = 300
export const GRACE_DAYS = 7                    // access kept this long after a failed renewal
