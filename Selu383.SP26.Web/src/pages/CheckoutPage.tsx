import { useEffect, useMemo, useState } from "react";
import { loadStripe, type Stripe, type StripeElements } from "@stripe/stripe-js";
import { Elements, CardElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { locationsApi } from "../api/locationsApi";
import { orderApi } from "../api/orderApi";
import { paymentsApi } from "../api/paymentsApi";
import { stripeApi } from "../api/stripeApi";
import { useAuth } from "../store/authStore";
import { useCart } from "../store/cartStore";
import type { Location } from "../types/location.types";
import type { PageProps } from "../types/router.types";
import { filterRewardsExclusiveNamedItems } from "../utils/rewardsExclusiveItems";
import { calculatePointsEarned } from "../utils/rewardsProgram";
import { CommerceTopRail } from "./commerceShared";

const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;
const stripePromise = stripePublishableKey ? loadStripe(stripePublishableKey) : null;

const DEMO_CARD = {
  number: "4242 4242 4242 4242",
  exp: "12/34",
  cvc: "123",
  zip: "70402",
} as const;

function digitsOnly(value: string) {
  return value.replace(/\D/g, "");
}

function formatCardNumber(value: string) {
  const digits = digitsOnly(value).slice(0, 16);
  const groups = digits.match(/.{1,4}/g) ?? [];
  return groups.join(" ");
}

function formatExpiry(value: string) {
  const digits = digitsOnly(value).slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}/${digits.slice(2)}`;
}

function formatCardPreview(value: string) {
  const lastFour = digitsOnly(value).slice(-4) || "4242";
  return `•••• •••• •••• ${lastFour}`;
}

const orderTypes = [
  { value: "pickup", label: "Pickup" },
  { value: "drive-thru", label: "Drive-thru" },
];

const CARD_ELEMENT_OPTIONS = {
  style: {
    base: {
      color: "#1b1713",
      fontFamily: "'Inter', sans-serif",
      fontSize: "16px",
      "::placeholder": { color: "rgba(27,23,19,0.4)" },
    },
    invalid: { color: "#f87171" },
  },
};

type CheckoutFormCommonProps = PageProps & {
  stripeConfigured: boolean;
  stripe: Stripe | null;
  elements: StripeElements | null;
};

function CheckoutFormCommon({ navigate, stripeConfigured, stripe, elements }: CheckoutFormCommonProps) {
  const { user } = useAuth();
  const { clear, items } = useCart();
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState(1);
  const [orderType, setOrderType] = useState("pickup");
  const [pickupName, setPickupName] = useState(user?.userName ?? "");
  const [specialInstructions, setSpecialInstructions] = useState("");
  const [cardError, setCardError] = useState("");
  const [demoCardNumber, setDemoCardNumber] = useState<string>(DEMO_CARD.number);
  const [demoCardExpiry, setDemoCardExpiry] = useState<string>(DEMO_CARD.exp);
  const [demoCardCvc, setDemoCardCvc] = useState<string>(DEMO_CARD.cvc);
  const [demoCardZip, setDemoCardZip] = useState<string>(DEMO_CARD.zip);
  const [demoCardName, setDemoCardName] = useState<string>(user?.userName ?? "");
  const [statusMessage, setStatusMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const visibleItems = useMemo(() => filterRewardsExclusiveNamedItems(items), [items]);
  const visibleSubtotal = useMemo(
    () => visibleItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [visibleItems],
  );

  useEffect(() => {
    let isMounted = true;

    void locationsApi
      .getLocations()
      .then((nextLocations) => {
        if (!isMounted) return;
        setLocations(nextLocations);
        if (nextLocations[0]) setLocationId(nextLocations[0].id);
      })
      .catch(() => undefined);

    return () => { isMounted = false; };
  }, []);

  const isReady = useMemo(() => visibleItems.length > 0, [visibleItems.length]);
  const selectedLocation = locations.find((location) => location.id === locationId);
  const selectedOrderType = orderTypes.find((option) => option.value === orderType)?.label ?? "Pickup";
  const pointsEarned = calculatePointsEarned(visibleSubtotal);
  const demoCardLastFour = useMemo(() => digitsOnly(demoCardNumber).slice(-4) || "4242", [demoCardNumber]);
  const paymentSummaryLabel = stripeConfigured ? "Card (Stripe test)" : `Card •••• ${demoCardLastFour}`;

  async function submitCheckout() {
    if (!isReady) return;

    setStatusMessage("");
    setCardError("");

    const trimmedPickupName = pickupName.trim();
    if (!trimmedPickupName) {
      setStatusMessage("Pickup name is required.");
      return;
    }

    setSubmitting(true);

    try {
      const order = await orderApi.createOrder({
        locationId,
        orderType,
        pickupName: trimmedPickupName,
        specialInstructions,
        total: visibleSubtotal,
        items: visibleItems.map((item) => ({
          menuItemId: item.menuItemId,
          itemName: item.name,
          quantity: item.quantity,
          unitPrice: item.price,
          total: item.price * item.quantity,
          customizations: item.customizations,
          specialInstructions: "",
        })),
      });

      if (stripeConfigured && stripe && elements) {
        try {
          const cardElement = elements.getElement(CardElement);
          if (!cardElement) {
            setStatusMessage("Card element not ready. Please refresh and try again.");
            setSubmitting(false);
            return;
          }

          const { clientSecret, intentId } = await stripeApi.createIntent({
            orderId: order.id,
            amount: visibleSubtotal,
          });

          const { error } = await stripe.confirmCardPayment(clientSecret, {
            payment_method: { card: cardElement },
          });

          if (error) {
            setCardError(error.message ?? "Payment failed. Please try again.");
            setSubmitting(false);
            return;
          }

          await paymentsApi.checkout({
            orderId: order.id,
            paymentMethod: "Stripe",
            amount: visibleSubtotal,
            cardLastFour: "0000",
            stripeIntentId: intentId,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (!message.toLowerCase().includes("stripe is not configured")) {
            throw error;
          }

          const cardLastFour = demoCardLastFour;
          await paymentsApi.checkout({
            orderId: order.id,
            paymentMethod: "Card",
            amount: visibleSubtotal,
            cardLastFour,
          });
        }
      } else {
        const cardLastFour = demoCardLastFour;
        await paymentsApi.checkout({
          orderId: order.id,
          paymentMethod: "Card",
          amount: visibleSubtotal,
          cardLastFour,
        });
      }

      clear();
      navigate(`/orders?id=${order.id}`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Checkout failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="commerce-page reserve-page">
      <header className="commerce-topbar">
        <CommerceTopRail activeTab="order" navigate={navigate} />
      </header>

      <section className="commerce-canvas">
        <section className="commerce-hero reserve-hero">
          <div className="commerce-hero-copy">
            <p className="commerce-kicker">Reservation</p>
            <h1>BOOK YOUR TABLE</h1>
            <p className="commerce-hero-description">
              Set the store, choose how you want the order handled, and keep payment details ready so the
              checkout feels as smooth as the rest of the experience.
            </p>

            <div className="commerce-hero-pills">
              <span className="commerce-hero-pill">{selectedLocation?.name ?? "Choose a store"}</span>
              <span className="commerce-hero-pill">{selectedOrderType}</span>
              <span className="commerce-hero-pill">{visibleItems.length} items reserved</span>
            </div>
          </div>

          <aside className="commerce-summary-card reserve-summary-card">
            <p className="commerce-panel-kicker">Payment summary</p>
            <h2>Reservation overview</h2>

            <div className="commerce-summary-row">
              <span>Items</span>
              <strong>{visibleItems.length}</strong>
            </div>
            <div className="commerce-summary-row">
              <span>Total</span>
              <strong>${visibleSubtotal.toFixed(2)}</strong>
            </div>
            <div className="commerce-summary-row">
              <span>Payment</span>
              <strong>{paymentSummaryLabel}</strong>
            </div>
            <div className="commerce-summary-row">
              <span>Points after payment</span>
              <strong>{pointsEarned}</strong>
            </div>

            <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
              <button
                className="commerce-primary-button commerce-primary-button-block"
                disabled={submitting || !isReady || !pickupName.trim() || (stripeConfigured && (!stripe || !elements))}
                onClick={submitCheckout}
                type="button"
              >
                {submitting ? "Processing..." : stripeConfigured ? "Place order" : "Place order (demo)"}
              </button>
            </div>
          </aside>
        </section>

        <section className="reserve-content-grid">
          <section className="commerce-panel reserve-form-panel">
            <div className="commerce-panel-heading">
              <div>
                <p className="commerce-panel-kicker">Cart to payment</p>
                <h2>Reservation details</h2>
              </div>
            </div>

            <div className="reserve-order-type-row">
              {orderTypes.map((option) => (
                <div style={{ display: "flex", justifyContent: "center", width: "100%" }} key={option.value}>
                  <button
                    className={option.value === orderType ? "reserve-type-pill active" : "reserve-type-pill"}
                    onClick={() => setOrderType(option.value)}
                    type="button"
                  >
                    {option.label}
                  </button>
                </div>
              ))}
            </div>

            {!user && (
              <div style={{ padding: "12px 16px", borderRadius: 10, backgroundColor: "#fff3cd", marginBottom: 8 }}>
                <strong>Checking out as guest.</strong> <button className="commerce-secondary-button" style={{ marginLeft: 8, padding: "4px 12px" }} onClick={() => navigate("/login")} type="button">Sign in</button> to earn points and save order history.
              </div>
            )}

            <div className="reserve-form-grid">
              <label className="commerce-field">
                <span>Store</span>
                <select
                  className="commerce-select"
                  value={locationId}
                  onChange={(event) => setLocationId(Number(event.target.value))}
                >
                  {locations.map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="commerce-field">
                <span>Pickup name (required)</span>
                <input
                  className="commerce-input"
                  value={pickupName}
                  onChange={(event) => setPickupName(event.target.value)}
                  placeholder="Enter a pickup name"
                  required
                />
              </label>

              <div className="commerce-field commerce-field-full">
                <span>Payment details</span>
                {stripeConfigured ? (
                  <>
                    <p style={{ fontSize: "0.85rem", color: "rgba(27,23,19,0.68)", margin: "0 0 10px" }}>
                      Test checkout (no real charges). Use any Stripe test card.
                    </p>
                    <div className="stripe-card-wrapper">
                      <CardElement options={CARD_ELEMENT_OPTIONS} onChange={() => setCardError("")} />
                    </div>
                    {cardError ? <p className="stripe-card-error">{cardError}</p> : null}
                  </>
                ) : (
                  <>
                    <div className="demo-payment-header">
                      <strong>Payment method</strong>
                      <span className="demo-payment-badge">Demo</span>
                    </div>
                    <p className="demo-payment-copy">This is a demo checkout — no real charges are made.</p>

                    <div className="demo-payment-preview">
                      <span className="demo-payment-preview-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="2" y="5" width="20" height="14" rx="2" />
                          <path d="M2 10h20" />
                          <path d="M6 15h2" />
                        </svg>
                      </span>
                      <div style={{ display: "grid", gap: 2, minWidth: 0, flex: 1 }}>
                        <span className="demo-payment-preview-label">Card</span>
                        <strong className="demo-payment-preview-number">{formatCardPreview(demoCardNumber)}</strong>
                      </div>
                      <span className="demo-payment-preview-lock" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="5" y="11" width="14" height="10" rx="2" />
                          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                        </svg>
                      </span>
                    </div>

                    <div className="demo-payment-fields">
                      <label className="commerce-field demo-payment-span-full">
                        <span>Card number</span>
                        <input
                          className="commerce-input"
                          value={demoCardNumber}
                          onChange={(event) => {
                            setDemoCardNumber(formatCardNumber(event.target.value));
                            setCardError("");
                          }}
                          inputMode="numeric"
                          autoComplete="cc-number"
                          placeholder={DEMO_CARD.number}
                          maxLength={19}
                        />
                      </label>

                      <label className="commerce-field">
                        <span>Expiry</span>
                        <input
                          className="commerce-input"
                          value={demoCardExpiry}
                          onChange={(event) => setDemoCardExpiry(formatExpiry(event.target.value))}
                          inputMode="numeric"
                          autoComplete="cc-exp"
                          placeholder="MM/YY"
                          maxLength={5}
                        />
                      </label>

                      <label className="commerce-field">
                        <span>CVC</span>
                        <input
                          className="commerce-input"
                          value={demoCardCvc}
                          onChange={(event) => setDemoCardCvc(digitsOnly(event.target.value).slice(0, 4))}
                          inputMode="numeric"
                          autoComplete="cc-csc"
                          placeholder={DEMO_CARD.cvc}
                          maxLength={4}
                          type="password"
                        />
                      </label>

                      <label className="commerce-field">
                        <span>Name on card</span>
                        <input
                          className="commerce-input"
                          value={demoCardName}
                          onChange={(event) => setDemoCardName(event.target.value)}
                          autoComplete="cc-name"
                          placeholder={pickupName.trim() || "Demo User"}
                        />
                      </label>

                      <label className="commerce-field">
                        <span>ZIP code</span>
                        <input
                          className="commerce-input"
                          value={demoCardZip}
                          onChange={(event) => setDemoCardZip(digitsOnly(event.target.value).slice(0, 10))}
                          inputMode="numeric"
                          autoComplete="postal-code"
                          placeholder={DEMO_CARD.zip}
                          maxLength={10}
                        />
                      </label>
                    </div>

                    {cardError ? <p className="stripe-card-error">{cardError}</p> : null}

                    <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
                      <button
                        className="commerce-secondary-button demo-payment-button"
                        onClick={() => {
                          setDemoCardNumber(DEMO_CARD.number);
                          setDemoCardExpiry(DEMO_CARD.exp);
                          setDemoCardCvc(DEMO_CARD.cvc);
                          setDemoCardZip(DEMO_CARD.zip);
                          setDemoCardName((current) => current || pickupName.trim() || user?.userName || "Demo User");
                          setCardError("");
                        }}
                        type="button"
                      >
                        Use demo card
                      </button>
                    </div>
                  </>
                )}
              </div>

              <label className="commerce-field commerce-field-full">
                <span>Special instructions</span>
                <textarea
                  className="commerce-textarea"
                  rows={4}
                  value={specialInstructions}
                  onChange={(event) => setSpecialInstructions(event.target.value)}
                />
              </label>
            </div>

            {statusMessage ? <p className="commerce-inline-status commerce-inline-status-error">{statusMessage}</p> : null}
          </section>

          <section className="commerce-panel reserve-order-panel">
            <div className="commerce-panel-heading">
              <div>
                <p className="commerce-panel-kicker">Current cart</p>
                <h2>Your order</h2>
              </div>
              <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
                <button className="commerce-secondary-button" onClick={() => navigate("/cart")} type="button">
                  Edit cart
                </button>
              </div>
            </div>

            {visibleItems.length === 0 ? (
              <div className="commerce-empty-state">
                <h3>Your cart is still empty.</h3>
                <p>Add menu items first, then come back here to finalize the reservation.</p>
                <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
                  <button className="commerce-primary-button" onClick={() => navigate("/menu")} type="button">
                    Browse menu
                  </button>
                </div>
              </div>
            ) : (
              <div className="reserve-lineup">
                {visibleItems.map((item) => (
                  <article className="reserve-line-card" key={item.id}>
                    <div className="reserve-line-copy">
                      <span>{item.quantity}x</span>
                      <div>
                        <strong>{item.name}</strong>
                        <p>{item.customizations || "Standard build"}</p>
                      </div>
                    </div>
                    <strong>${(item.price * item.quantity).toFixed(2)}</strong>
                  </article>
                ))}
              </div>
            )}
          </section>
        </section>
      </section>
    </div>
  );
}

function CheckoutFormStripe(props: PageProps) {
  const stripe = useStripe();
  const elements = useElements();
  return <CheckoutFormCommon {...props} stripeConfigured stripe={stripe} elements={elements} />;
}

function CheckoutFormNoStripe(props: PageProps) {
  return <CheckoutFormCommon {...props} stripeConfigured={false} stripe={null} elements={null} />;
}

export default function CheckoutPage({ navigate }: PageProps) {
  if (stripePromise) {
    return (
      <Elements stripe={stripePromise}>
        <CheckoutFormStripe navigate={navigate} query={new URLSearchParams()} />
      </Elements>
    );
  }
  return <CheckoutFormNoStripe navigate={navigate} query={new URLSearchParams()} />;
}
