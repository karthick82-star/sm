from datetime import datetime
from unittest.mock import MagicMock
import pytest

import commerce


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


def test_tuesday_only_and_min_balance_withdrawal():
    tuesday = datetime(2026, 12, 8, 12, 0, tzinfo=commerce.IST)   # Tuesday
    wednesday = datetime(2026, 12, 9, 12, 0, tzinfo=commerce.IST) # Wednesday

    assert commerce.is_withdrawal_day(tuesday) is True
    assert commerce.is_withdrawal_day(wednesday) is False

    assert "Tuesdays" in commerce.withdrawal_error(250, 500, wednesday)
    assert "greater than ₹200" in commerce.withdrawal_error(200, 200, tuesday)
    assert "Minimum withdrawal" in commerce.withdrawal_error(150, 500, tuesday)
    assert "higher than" in commerce.withdrawal_error(600, 500, tuesday)
    assert commerce.withdrawal_error(300, 500, tuesday) is None


def test_bank_and_ifsc_validation():
    assert commerce.valid_ifsc("SBIN0001234") is True
    assert commerce.valid_ifsc("BADIFSC") is False

    bank = commerce.normalize_bank("Ravi Kumar", "123456789012", "SBI", "sbin0001234")
    assert bank["maskedAccount"] == "****9012"
    assert bank["ifsc"] == "SBIN0001234"


def test_unique_otp_selection():
    code = commerce.pick_unused_otp({"111111", "222222"}, ["111111", "333333"])
    assert code == "333333"


def test_credit_wallet_tracks_commission_and_ledger(monkeypatch):
    monkeypatch.setattr(commerce.fb_firestore, "SERVER_TIMESTAMP", "TS")
    writes = []

    class FakeRef:
        def __init__(self, path):
            self.path = path

    class FakeCol:
        def __init__(self, name):
            self.name = name

        def document(self, doc_id=None):
            return FakeRef(f"{self.name}/{doc_id or 'auto'}")

    class FakeDB:
        def collection(self, name):
            return FakeCol(name)

    class FakeTx:
        def set(self, ref, data, merge=False):
            writes.append((ref.path, data, merge))

    tx = FakeTx()
    db = FakeDB()
    commerce._credit_wallet(
        tx, db, "mech_1", 850.0, 150.0, "bk_123", "Service earning (85%)",
        {"balance": 100.0, "totalEarned": 100.0, "totalCommission": 20.0, "registrationPaid": True},
    )

    wallet_write = [w for w in writes if w[0] == "wallets/mech_1"][0][1]
    assert wallet_write["balance"] == 950.0
    assert wallet_write["totalEarned"] == 950.0
    assert wallet_write["totalCommission"] == 170.0

    txn_writes = [w[1] for w in writes if w[0].startswith("walletTransactions/")]
    assert len(txn_writes) == 2
    assert {t["type"] for t in txn_writes} == {"credit", "commission"}
