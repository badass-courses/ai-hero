/** The pages whose own address names one person's thing. */
export const ID_PATH =
	/^\/(team-invoice\/confirm|invoices|transfer|purchases|profile|certificates)\/[^/]+/

/**
 * Links in emails can say who is reading. Google Analytics and Ads report the
 * address of every page, so this runs before them, and before Next reads the
 * address. Keep it first in the root head, inline and synchronous. An unknown
 * page has no such head: see `instrumentation-client.ts`.
 *
 * - An old `/confirm?email=` link becomes today's: see `confirm-address.ts`.
 * - The reader's Kit id and hash leave the address, and
 *   `useConvertkitSubscriberUrlParam` puts the id in the cookie. Taken off
 *   later, they would count as another visit. The two preference pages keep
 *   them, to check on each render. A survey reads them from the tab: see
 *   `survey-link.ts`.
 * - A page that needs something personal in its address keeps it, and Google is
 *   told the address without. Google reads the address again when a page moves
 *   without loading and when a form is used, and puts what it read on
 *   `dataLayer`, so what passes there is cleaned too. That includes a share
 *   link to another site with one of our addresses in it.
 * - A certificate's title is its owner's name. Google is told another one there,
 *   and on the page after it, where it can still read the old title.
 *
 * Both tags read the path themselves when they start, whatever they are told:
 * Ads for its first report, and either one for a report on the script itself,
 * sent on a few loads. So neither starts on an `ID_PATH`. Analytics starts on
 * the next page. Ads reads the title too, which can still be the old one there,
 * so it waits for the next full load. See `google-analytics-tag.tsx` and
 * `google-ads.tsx`.
 *
 * Any other address is left to Google, with its `utm` values and click ids.
 */
export const TIDY_ADDRESS_BOOTSTRAP = `(function () {
  window.aihAddressTidied = true;
  var here = new URL(location.href);
  var query = here.searchParams;
  var oldConfirm = here.pathname === '/confirm' && query.has('email');
  if (oldConfirm) {
    var email = query.get('email');
    query.delete('email');
    try {
      var sent = Date.now().toString(36);
      if (email) {
        sessionStorage.setItem('confirm-address:' + sent, email);
        query.set('sent', sent);
      }
    } catch (_) {}
  }
  var id = query.get('ck_subscriber_id');
  var hash = query.get('sh_kit');
  var reader = (id !== null || hash !== null) && !/^\\/(unsubscribed|preferences)$/.test(here.pathname);
  if (reader) {
    window.aihReaderId = id;
    if (here.pathname.indexOf('/survey/') === 0) {
      var link = 'reader-link:' + here.pathname;
      try {
        // A link without a hash can be another reader's.
        if (hash) sessionStorage.setItem(link, JSON.stringify({ subscriberId: id || undefined, shKit: hash }));
        else sessionStorage.removeItem(link);
      } catch (_) {}
    }
    query.delete('ck_subscriber_id');
    query.delete('sh_kit');
  }
  if (oldConfirm || reader)
    history.replaceState(history.state, '', here.pathname + here.search + here.hash);

  var personal = /^(email|t|pt|token|ticket|code|coupon|couponId|usedCouponId|claim|user_code|userId|purchaseId|upgradeFromPurchaseId|shownTotalCents|totalCents|subscriptionId|session_id|buyPathId|checkoutHandoff|checkoutUrl|ip_address|organizationId|callbackUrl|cancelUrl|sh_kit|subscriber_id|subscriber_hash|email_sha256|(ck|kit)_(subscriber_id|email_sha256))$/;
  function tidyShare(address) {
    if (!/^https?:/.test(address)) return address;
    try {
      var url = new URL(address);
      var changed = false;
      Array.from(url.searchParams).forEach(function (pair) {
        var value = pair[1].replace(/\\S+/g, function (word) {
          return word.indexOf(location.origin) === 0 ? tidy(word) : word;
        });
        if (value === pair[1]) return;
        url.searchParams.set(pair[0], value);
        changed = true;
      });
      return changed ? url.href : address;
    } catch (_) {
      return address;
    }
  }
  function tidy(address) {
    var whole = address.indexOf(location.origin) === 0;
    if (!whole && !/^\\/(?!\\/)/.test(address)) return tidyShare(address);
    try {
      var url = new URL(address, location.origin);
      var was = url.href;
      Array.from(url.searchParams).forEach(function (pair) {
        // A video link's \`t\` is a time.
        if (pair[0] === 't' && /^[\\dhms]*$/.test(pair[1])) return;
        if (personal.test(pair[0]) || /@/.test(pair[1])) url.searchParams.delete(pair[0]);
      });
      url.pathname = url.pathname.replace(${ID_PATH}, '/$1/removed');
      if (url.href === was) return address;
      return whole ? url.href : url.pathname + url.search + url.hash;
    } catch (_) {
      return address;
    }
  }
  window.aihTidyAddress = tidy;
  function tidyValues(from, to) {
    Object.keys(from).forEach(function (key) {
      var value = from[key];
      if (typeof value === 'string') to[key] = tidy(value);
      else if (value && Object.getPrototypeOf(value) === Object.prototype) to[key] = tidyValues(value, {});
      else if (to !== from) to[key] = value;
    });
    return to;
  }

  var layer = window.dataLayer = window.dataLayer || [];
  var push = layer.push;
  layer.push = function () {
    Array.from(arguments).forEach(function (entry) {
      if (entry && typeof entry === 'object') tidyValues(entry, entry);
    });
    return push.apply(layer, arguments);
  };

  var at = location.href;
  var telling = false;
  function named(address) {
    return address.indexOf(location.origin + '/certificates/') === 0;
  }
  function tell(from) {
    if (!telling && tidy(at) === at && tidy(from) === from) return;
    telling = true;
    (function () { layer.push(arguments); })('set', {
      page_location: at,
      page_referrer: from || undefined,
      page_title: named(at) || named(from) ? 'AI Hero' : undefined
    });
  }
  tell(document.referrer);
  function moved() {
    var from = at;
    at = location.href;
    if (at !== from) tell(from);
  }
  ['pushState', 'replaceState'].forEach(function (name) {
    var change = history[name];
    history[name] = function () {
      change.apply(this, arguments);
      moved();
    };
  });
  addEventListener('popstate', moved, true);
})();`

declare global {
	interface Window {
		aihReaderId?: string | null
		aihAddressTidied?: boolean
		/** An address of this site without anything personal in it. */
		aihTidyAddress?: (address: string) => string
	}
}
