# infra

Clock synchronisation (NTP) is required on the stand: an honest worker is refused when its node's clock runs more than 300 s ahead of the coordinator (the invoice then looks created in the future, `MAX_INVOICE_FUTURE_S`).
A node clock far behind is refused too: an invoice is refused when less than 600 s of its expiry are left by the coordinator's clock (about 3000 s behind with the default expiry of 3600 s).
