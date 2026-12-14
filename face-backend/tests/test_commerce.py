from datetime import datetime
import pytest

import commerce


class _FakeSnap:
    def __init__(self, doc_id, data):
        self.id = doc_id
        self._data = data
        self.exists = data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


class _FakeRef:
    def __init__(self, store, path):
        self.store = store
        self.path = path
        self.id = path.split("/")[-1]

    def get(self, transaction=None):
        if transaction is not None and getattr(transaction, "wrote", False):
            raise ValueError("Firestore read-after-write in transaction!")
        return _FakeSnap(self.id, self.store.get(self.path))

    def set(self, data, merge=False):
        if merge and self.path in self.store:
            self.store[self.path] = {**self.store[self.path], **data}
        else:
            self.store[self.path] = dict(data)

    def update(self, data):
        if self.path not in self.store:
            raise KeyError(self.path)
        self.store[self.path] = {**self.store[self.path], **data}

    def delete(self):
        self.store.pop(self.path, None)


class _FakeCol:
    def __init__(self, store, name):
        self.store = store
        self.name = name

    def document(self, doc_id=None):
        if not doc_id:
            self.store["_seq"] = self.store.get("_seq", 0) + 1
            doc_id = f"auto_{self.store['_seq']}"
        return _FakeRef(self.store, f"{self.name}/{doc_id}")

    def where(self, field, op, val):
        return _FakeQuery(self.store, self.name, [(field, op, val)])

    def order_by(self, field):
        return _FakeQuery(self.store, self.name, [], order_field=field)

    def stream(self):
        prefix = f"{self.name}/"
        return [_FakeSnap(k.split("/", 1)[1], v) for k, v in list(self.store.items()) if isinstance(v, dict) and k.startswith(prefix)]


class _FakeQuery:
    def __init__(self, store, name, filters, order_field=None, start_val=None, end_val=None):
        self.store = store
        self.name = name
        self.filters = filters
        self.order_field = order_field
        self.start_val = start_val
        self.end_val = end_val

    def where(self, field, op, val):
        return _FakeQuery(self.store, self.name, self.filters + [(field, op, val)], self.order_field, self.start_val, self.end_val)

    def start_at(self, vals):
        return _FakeQuery(self.store, self.name, self.filters, self.order_field, vals[0], self.end_val)

    def end_at(self, vals):
        return _FakeQuery(self.store, self.name, self.filters, self.order_field, self.start_val, vals[0])

    def limit(self, _n):
        return self

    def stream(self):
        out = []
        prefix = f"{self.name}/"
        for k, v in list(self.store.items()):
            if not isinstance(v, dict) or not k.startswith(prefix):
                continue
            if not all(op == "==" and v.get(f) == val for f, op, val in self.filters):
                continue
            if self.order_field:
                val = v.get(self.order_field)
                if val is None:
                    continue
                if self.start_val is not None and val < self.start_val:
                    continue
                if self.end_val is not None and val > self.end_val:
                    continue
            out.append(_FakeSnap(k.split("/", 1)[1], v))
        return out


class _FakeTx:
    def __init__(self):
        self.wrote = False

    def set(self, ref, data, merge=False):
        self.wrote = True
        ref.set(data, merge=merge)

    def update(self, ref, data):
        self.wrote = True
        ref.update(data)

    def delete(self, ref):
        self.wrote = True
        ref.delete()


class FakeDB:
    def __init__(self, initial=None):
        self.store = dict(initial or {})

    def collection(self, name):
        return _FakeCol(self.store, name)

    def transaction(self):
        return _FakeTx()


@pytest.fixture(autouse=True)
def _patch_tx(monkeypatch):
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", "TS")
    monkeypatch.setattr(commerce.fb_firestore, "transactional", lambda fn: (lambda tx: fn(tx)))


def test_razorpay_test_mode_only(monkeypatch):
    monkeypatch.setenv("RAZORPAY_MODE", "test")
    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_abc123")
    monkeypatch.setenv("RAZORPAY_KEY_SECRET", "secret_test")
    assert commerce.razorpay_keys() == ("rzp_test_abc123", "secret_test")

    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_live_abc123")
    with pytest.raises(commerce.CommerceError) as exc:
        commerce.razorpay_keys()
    assert "rzp_test_" in exc.value.detail

    monkeypatch.setenv("RAZORPAY_KEY_ID", "rzp_test_abc123")
    monkeypatch.setenv("RAZORPAY_MODE", "live")
    with pytest.raises(commerce.CommerceError):
        commerce.razorpay_keys()


def test_razorpay_signature_verification():
    sig = commerce.payment_signature("sec_123", "order_1", "pay_1")
    assert commerce.signatures_match("sec_123", "order_1", "pay_1", sig) is True
    assert commerce.signatures_match("sec_123", "order_1", "pay_2", sig) is False
    assert commerce.signatures_match("sec_123", "order_1", "pay_1", "") is False


def test_split_commission_15_85():
    res = commerce.split_commission(1000)
    assert res == {"amount": 1000.0, "commission": 150.0, "mechanicEarning": 850.0}


def test_ensure_mechanic_wallet_once_1000_no_duplicate():
    db = FakeDB({
        "users/mech1": {"role": "mechanic", "name": "Ravi"},
        "users/cust1": {"role": "customer", "name": "Cust"},
    })
    first = commerce.ensure_mechanic_wallet(db, "mech1")
    assert first["created"] is True
    assert first["balance"] == 1000.0
    assert db.store["wallets/mech1"]["balance"] == 1000.0
    assert db.store["wallets/mech1"]["initialDemoCredit"] == 1000.0

    # Existing mechanic logging in again must NOT receive another ₹1,000
    second = commerce.ensure_mechanic_wallet(db, "mech1")
    assert second["created"] is False
    assert second["balance"] == 1000.0
    txns = [v for k, v in db.store.items() if k.startswith("walletTransactions/")]
    assert len(txns) == 1
    assert txns[0]["type"] == "initial_demo_credit"

    with pytest.raises(commerce.CommerceError):
        commerce.ensure_mechanic_wallet(db, "cust1")


def test_simulated_payment_success_failure_cancellation_and_no_duplicate():
    db = FakeDB({
        "users/cust1": {"role": "customer", "name": "Cust"},
        "users/mech1": {"role": "mechanic", "name": "Mech"},
        "wallets/mech1": {"balance": 1000.0, "initialDemoCredit": 1000.0, "totalEarned": 0.0, "totalCommission": 0.0, "registrationPaid": True},
        "bookings/bk1": {"customerId": "cust1", "mechanicId": "mech1", "status": "completed", "quote": 1000.0, "paymentStatus": "unpaid", "settled": False},
    })

    # Failed payment does NOT create paid record or credit wallet
    fail_res = commerce.simulate_booking_payment(db, "cust1", "bk1", "failed")
    assert fail_res["status"] == "failed"
    assert db.store["bookings/bk1"]["paymentStatus"] == "failed"
    assert db.store["wallets/mech1"]["balance"] == 1000.0

    # Cancelled payment keeps booking unpaid/cancelled
    cancel_res = commerce.simulate_booking_payment(db, "cust1", "bk1", "cancelled")
    assert cancel_res["cancelled"] is True
    assert db.store["bookings/bk1"]["paymentStatus"] == "cancelled"
    assert db.store["wallets/mech1"]["balance"] == 1000.0

    # Successful simulated payment credits 85% and records 15% commission
    ok_res = commerce.simulate_booking_payment(db, "cust1", "bk1", "success")
    assert ok_res["paid"] is True
    assert ok_res["commission"] == 150.0
    assert ok_res["mechanicEarning"] == 850.0
    assert db.store["wallets/mech1"]["balance"] == 1850.0
    assert db.store["wallets/mech1"]["totalCommission"] == 150.0

    # Duplicate payment request is rejected
    with pytest.raises(commerce.CommerceError) as exc:
        commerce.simulate_booking_payment(db, "cust1", "bk1", "success")
    assert exc.value.status == 409
    assert db.store["wallets/mech1"]["balance"] == 1850.0


def test_tuesday_only_min_200_no_negative_and_admin_review():
    tuesday = datetime(2026, 12, 8, 12, 0, tzinfo=commerce.IST)
    wednesday = datetime(2026, 12, 9, 12, 0, tzinfo=commerce.IST)

    db = FakeDB({
        "users/mech1": {"role": "mechanic", "name": "Mech"},
        "users/admin1": {"role": "admin", "name": "Admin"},
        "wallets/mech1": {
            "balance": 1000.0,
            "registrationPaid": True,
            "bankDetails": {"accountHolder": "Mech", "accountNumber": "123456789012", "maskedAccount": "****9012", "bankName": "SBI", "ifsc": "SBIN0001234"},
        },
    })

    # Non-Tuesday rejected
    with pytest.raises(commerce.CommerceError) as e1:
        commerce.request_withdrawal(db, "mech1", 300, None, now=wednesday)
    assert "Tuesdays" in e1.value.detail

    # Below ₹200 rejected
    with pytest.raises(commerce.CommerceError) as e2:
        commerce.request_withdrawal(db, "mech1", 150, None, now=tuesday)
    assert "Minimum withdrawal" in e2.value.detail

    # Cannot exceed balance (no negative wallet)
    with pytest.raises(commerce.CommerceError) as e3:
        commerce.request_withdrawal(db, "mech1", 1500, None, now=tuesday)
    assert "higher than" in e3.value.detail

    # Valid Tuesday withdrawal
    req = commerce.request_withdrawal(db, "mech1", 400, None, now=tuesday)
    assert req["status"] == "pending"
    assert db.store["wallets/mech1"]["balance"] == 600.0
    assert db.store["wallets/mech1"]["pendingWithdrawal"] == 400.0

    # Admin approval updates demo ledger without real payout
    app_res = commerce.review_withdrawal(db, "admin1", req["id"], True)
    assert app_res["status"] == "approved"
    assert db.store["wallets/mech1"]["pendingWithdrawal"] == 0.0
    assert db.store["wallets/mech1"]["totalWithdrawn"] == 400.0
    assert db.store["wallets/mech1"]["balance"] == 600.0


def test_bank_and_ifsc_and_unique_otp():
    assert commerce.valid_ifsc("SBIN0001234") is True
    assert commerce.valid_ifsc("BADIFSC") is False
    bank = commerce.normalize_bank("Ravi Kumar", "123456789012", "SBI", "sbin0001234")
    assert bank["maskedAccount"] == "****9012"
    assert commerce.pick_unused_otp({"111111", "222222"}, ["111111", "333333"]) == "333333"
