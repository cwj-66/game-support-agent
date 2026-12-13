from app.services.account_service import lookup_account_core
import json
print(json.dumps({fields: lookup_account_core('10003', fields) for fields in ('status', 'recharge', '')}, ensure_ascii=False))
