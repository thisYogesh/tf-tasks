import { Component } from '@theme/component';

/**
 * @typedef {Object} AvailabilityEntry
 * @property {string|number} productId - The external variant/product ID
 * @property {boolean} available - Whether the variant is available for this fulfilment type
 */

/**
 * @typedef {Object} AvailabilityResponse
 * @property {AvailabilityEntry[]} delivery - Availability entries for delivery fulfilment
 * @property {AvailabilityEntry[]} pickup - Availability entries for pickup fulfilment
 * @property {AvailabilityEntry[]} shipment - Availability entries for shipment fulfilment
 */

/**
 * @typedef {Object} PersonalisationDrawerRefs
 * @property {HTMLElement} fulfilmentInputs - Container for fulfilment radio inputs
 * @property {HTMLElement[]} variantItems - Array of variant item elements
 */

/**
 * Custom element that manages variant availability checking
 * within a personalisation drawer. On open, normal products call
 * the availability API; goody products skip the call and render
 * all variants enabled with fulfilment inputs hidden.
 *
 * @extends {Component<PersonalisationDrawerRefs>}
 */
class PersonalisationDrawerComponent extends Component {
  /** @type {AbortController | null} */
  #abortController = null;

  /** @type {AvailabilityResponse | null} */
  #cachedResponse = null;

  /** @type {boolean} */
  #isOpen = false;

  /**
   * Opens the drawer and initiates the appropriate availability flow.
   * Goody products skip the API call; normal products fetch availability.
   */
  async open() {
    this.#isOpen = true;
    this.removeAttribute('hidden');

    const isGoody = this.dataset.isGoody === 'true';

    if (isGoody) {
      this.#handleGoodyProduct();
    } else {
      await this.#handleNormalProduct();
    }
  }

  /**
   * Closes the drawer and aborts any in-flight requests.
   */
  close() {
    this.#isOpen = false;
    this.setAttribute('hidden', '');

    if (this.#abortController) {
      this.#abortController.abort();
      this.#abortController = null;
    }
  }

  connectedCallback() {
    super.connectedCallback();
    this.#bindFulfilmentChangeListener();
  }

  disconnectedCallback() {
    if (this.#abortController) {
      this.#abortController.abort();
      this.#abortController = null;
    }
  }

  /**
   * Handles goody product flow: enables all variants and hides fulfilment inputs.
   */
  #handleGoodyProduct() {
    const variantElements = this.#getVariantElements();

    for (const el of variantElements) {
      el.removeAttribute('disabled');
      el.removeAttribute('aria-disabled');
      el.classList.remove('--variant-unavailable');
    }

    if (this.refs.fulfilmentInputs) {
      this.refs.fulfilmentInputs.setAttribute('hidden', '');
    }
  }

  /**
   * Handles normal product flow: collects variant IDs, reads localStorage
   * fulfilment data, calls the availability API, and applies results.
   */
  async #handleNormalProduct() {
    if (this.refs.fulfilmentInputs) {
      this.refs.fulfilmentInputs.removeAttribute('hidden');
    }

    const variantElements = this.#getVariantElements();
    const externalIds = [];

    for (const el of variantElements) {
      const id = el.dataset.externalVariantId;
      if (id) {
        externalIds.push(Number(id));
      }
    }

    if (externalIds.length === 0) return;

    const zipCode = localStorage.getItem('zipCode') || '';
    const country = localStorage.getItem('country') || '';
    const storeId = Number(localStorage.getItem('storeId')) || 0;
    const selectedDate = localStorage.getItem('selectedDate') || this.#getTodayDate();

    const requestBody = {
      productIds: externalIds,
      date: selectedDate,
      zipCode,
      country,
      storeId,
    };

    // Abort any previous in-flight request
    if (this.#abortController) {
      this.#abortController.abort();
    }
    this.#abortController = new AbortController();

    try {
      const response = await fetch('/apps/celigo/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: this.#abortController.signal,
      });

      if (!response.ok) {
        throw new Error(`Availability API returned ${response.status}`);
      }

      /** @type {AvailabilityResponse} */
      const data = await response.json();
      this.#cachedResponse = data;
      this.#applyAvailability();
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error('[PersonalisationDrawer] Availability fetch failed:', error);
    }
  }

  /**
   * Applies availability from the cached response using the active fulfilment type.
   * Reads the fulfilment preference from the currently checked radio input in the
   * drawer, falling back to localStorage.
   */
  #applyAvailability() {
    if (!this.#cachedResponse) return;

    const preference = this.#getActiveFulfilmentPreference();
    const entries = this.#cachedResponse[preference];

    if (!Array.isArray(entries)) return;

    // Build a map for quick lookup: externalId -> available
    const availabilityMap = new Map();
    for (const entry of entries) {
      availabilityMap.set(String(entry.productId), entry.available);
    }

    const variantElements = this.#getVariantElements();

    for (const el of variantElements) {
      const externalId = el.dataset.externalVariantId;
      const isAvailable = availabilityMap.get(externalId);

      if (isAvailable === false) {
        el.setAttribute('disabled', '');
        el.setAttribute('aria-disabled', 'true');
        el.classList.add('--variant-unavailable');
      } else {
        el.removeAttribute('disabled');
        el.removeAttribute('aria-disabled');
        el.classList.remove('--variant-unavailable');
      }
    }
  }

  /**
   * Returns the active fulfilment preference by checking the selected radio
   * input in the drawer, falling back to localStorage.
   *
   * @returns {'delivery'|'pickup'|'shipment'}
   */
  #getActiveFulfilmentPreference() {
    if (this.refs.fulfilmentInputs) {
      const checked = this.refs.fulfilmentInputs.querySelector('input[type="radio"]:checked');
      if (checked) {
        return /** @type {'delivery'|'pickup'|'shipment'} */ (checked.value);
      }
    }

    const stored = localStorage.getItem('fulfilmentPreference');
    if (stored === 'delivery' || stored === 'pickup' || stored === 'shipment') {
      return stored;
    }

    return 'delivery';
  }

  /**
   * Binds a change listener on the fulfilment radio inputs to re-apply
   * availability from the cached response without a new fetch.
   */
  #bindFulfilmentChangeListener() {
    if (!this.refs.fulfilmentInputs) return;

    this.refs.fulfilmentInputs.addEventListener('change', (event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'radio') {
        this.#applyAvailability();
      }
    });
  }

  /**
   * Returns all variant elements within the drawer that have a
   * `data-external-variant-id` attribute.
   *
   * @returns {HTMLElement[]}
   */
  #getVariantElements() {
    return /** @type {HTMLElement[]} */ (
      Array.from(this.querySelectorAll('[data-external-variant-id]'))
    );
  }

  /**
   * Returns today's date formatted as YYYY-MM-DD.
   *
   * @returns {string}
   */
  #getTodayDate() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}

if (!customElements.get('personalisation-drawer-component')) {
  customElements.define('personalisation-drawer-component', PersonalisationDrawerComponent);
}
