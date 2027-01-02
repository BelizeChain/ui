'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useWallet } from '@/contexts/WalletContext';
import { useUIStore } from '@/store/ui';
import { ConnectWalletPrompt } from '@/components/ui/ConnectWalletPrompt';
import {
  registerDomain,
  getUserDomains,
  getDomain,
  getPrimaryDomain,
  getHostedWebsite,
  getTextRecords,
  getMarketplaceListings,
  createSubdomain,
  purchaseDomain,
  setDomainResolution,
  setPrimaryDomain,
  clearPrimaryDomain,
  setTextRecord,
  removeTextRecord,
  updateHostingContent,
  hostWebsite,
  listDomainForSale,
  supportsPrimaryDomain,
  isDomainAvailable,
  type Domain,
  type DomainListing,
  type HostedWebsite,
  type HostingTier,
  type DomainTier,
} from '@/services/pallets/bns';
import {
  Globe,
  MagnifyingGlass,
  Plus,
  CheckCircle,
  Clock,
  ArrowLeft,
  X,
  Storefront,
  CloudArrowUp,
  Sparkle,
  Copy,
  Coins,
  Check,
  ArrowsClockwise,
  ShieldCheck,
  Fingerprint,
  FileText,
  Lightning,
} from 'phosphor-react';

interface DnsRecord {
  /**
   * `SS58` writes the dedicated wallet resolution; every other type is stored as
   * a free-form text record on chain.
   */
  type: 'SS58' | 'DID' | 'RWA' | 'TXT' | 'TXT_IPFS' | 'A' | 'CNAME';
  key: string;
  value: string;
}

interface DomainRecord {
  name: string;
  tld: '.bz' | '.caye' | '.belize';
  owner: string;
  resolvedAddress: string;
  /** Text record under `identity.w3c`, if the owner anchored one. */
  didIdentifier?: string;
  /** Text record under `landledger.deed`, if the owner anchored one. */
  landLedgerParcelId?: string;
  /** Content hash of the active hosted site, from `bns.hostedWebsites`. */
  hostedContentHash?: string;
  subdomains: string[];
  expires: string;
  records: DnsRecord[];
}

interface MarketListing {
  name: string;
  tld: '.bz' | '.caye' | '.belize';
  priceDalla: number;
  /** Only set when the listing is actually priced in bBZD. No DALLA/bBZD rate is assumed. */
  priceBBZD?: number;
  seller: string;
  category: 'Commercial' | 'Tourism' | 'Premium' | 'Civic';
  featured?: boolean;
}

const DOMAIN_TLDS = ['.bz', '.caye', '.belize'] as const;

/** `bns.activateHosting` tiers and their monthly fee (`calculate_hosting_fee`). */
const HOSTING_TIERS: ReadonlyArray<{
  tier: HostingTier;
  label: string;
  monthlyFee: number;
}> = [
  { tier: 0, label: 'Free', monthlyFee: 0 },
  { tier: 1, label: 'Basic', monthlyFee: 10 },
  { tier: 2, label: 'Pro', monthlyFee: 50 },
  { tier: 3, label: 'Enterprise', monthlyFee: 200 },
];

/** True when the value is a 0x-prefixed 32-byte hex digest (`[u8; 32]`). */
function isContentHash(value: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** `bns.registerDomain` tiers and their base price in DALLA (`calculate_domain_price`). */
const DOMAIN_TIERS: ReadonlyArray<{ tier: DomainTier; label: string; basePrice: number }> = [
  { tier: 0, label: 'Standard', basePrice: 100 },
  { tier: 1, label: 'Premium', basePrice: 500 },
  { tier: 2, label: 'Government', basePrice: 50 },
  { tier: 3, label: 'Verified', basePrice: 1000 },
];

/**
 * The pallet's registration fee: base price by tier × length multiplier
 * (1–2 chars ×10, 3 chars ×5, 4 chars ×2, rest ×1). Length counts the TLD too,
 * because the pallet measures the full `domain.len()`.
 */
function domainPrice(tier: DomainTier, fullName: string): number {
  const base = DOMAIN_TIERS.find((entry) => entry.tier === tier)?.basePrice ?? 100;
  const len = fullName.length;
  const multiplier = len <= 2 ? 10 : len === 3 ? 5 : len === 4 ? 2 : 1;
  return base * multiplier;
}

/** Human-readable payload size for the hosting panel. */
function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

/** Split a fully-qualified name like "shop.bz" into its label and TLD. */
function splitDomain(full: string): { name: string; tld: MarketListing['tld'] } {
  const dot = full.lastIndexOf('.');
  const suffix = dot > 0 ? full.slice(dot) : '';
  const tld = (DOMAIN_TLDS as readonly string[]).includes(suffix)
    ? (suffix as MarketListing['tld'])
    : DOMAIN_TLDS[0];
  return { name: dot > 0 ? full.slice(0, dot) : full, tld };
}

/**
 * Adapt an on-chain domain record to this page's view model.
 *
 * Subdomains are not indexed on chain, so that list stays empty rather than
 * being invented.
 */
function toDomainRecord(domain: Domain): DomainRecord {
  const { name, tld } = splitDomain(domain.name);
  const textRecords = domain.textRecords ?? [];

  // The dedicated wallet resolution and every text record are surfaced as rows
  // in the records table, so the DNS tab reflects exactly what is on chain.
  const records: DnsRecord[] = [
    ...(domain.resolvedAddress
      ? [{ type: 'SS58' as const, key: 'crypto.substrate', value: domain.resolvedAddress }]
      : []),
    ...textRecords.map((record) => ({
      type: 'TXT' as const,
      key: record.key,
      value: record.value,
    })),
  ];

  return {
    name,
    tld,
    owner: domain.owner,
    resolvedAddress: domain.resolvedAddress ?? '',
    // These two are text records on chain, not dedicated fields.
    didIdentifier: textRecords.find((r) => r.key === 'identity.w3c')?.value,
    landLedgerParcelId: textRecords.find((r) => r.key === 'landledger.deed')?.value,
    hostedContentHash: domain.hostedContentHash,
    subdomains: [],
    // `lockedUntil` is a block number, not a date — reported as such.
    expires: domain.expiryDate ? `block ${domain.expiryDate}` : 'Perpetual',
    records,
  };
}

/** Adapt an on-chain marketplace listing to this page's view model. */
function toMarketListing(listing: DomainListing): MarketListing {
  const { name, tld } = splitDomain(listing.domain);
  return {
    name,
    tld,
    priceDalla: Number(listing.price) || 0,
    seller: listing.seller,
    category: 'Commercial',
  };
}

export default function BNSPage() {
  const { selectedAccount, isConnected } = useWallet();
  const { addNotification } = useUIStore();

  const [activeTab, setActiveTab] = useState<'my-domains' | 'register' | 'dns-records' | 'hosting' | 'marketplace'>('my-domains');
  const [searchName, setSearchName] = useState('');
  const [selectedTld, setSelectedTld] = useState<'.bz' | '.caye' | '.belize'>('.bz');
  const [regTier, setRegTier] = useState<DomainTier>(0);
  const [isRegistering, setIsRegistering] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Selected Domain for Record / Subdomain Editing
  const [selectedDomainIndex, setSelectedDomainIndex] = useState<number>(0);

  // Subdomain Creation Form
  const [newSubdomainPrefix, setNewSubdomainPrefix] = useState('');
  const [isAddingSubdomain, setIsAddingSubdomain] = useState(false);

  // Hosted-content update form (raw 32-byte content hash)
  const [newIpfsCid, setNewIpfsCid] = useState('');
  const [isUpdatingCid, setIsUpdatingCid] = useState(false);

  // Hosting activation form (a domain with no `bns.hostedWebsites` entry)
  const [activateContentHash, setActivateContentHash] = useState('');
  const [activateTier, setActivateTier] = useState<HostingTier>(0);
  const [activateAutoRenew, setActivateAutoRenew] = useState(false);
  const [isActivatingHosting, setIsActivatingHosting] = useState(false);

  // New DNS Record Form
  const [newRecordType, setNewRecordType] = useState<DnsRecord['type']>('TXT');
  const [newRecordKey, setNewRecordKey] = useState('');
  const [newRecordValue, setNewRecordValue] = useState('');

  // LandLedger parcel the user wants to anchor to the selected domain
  const [draftLandParcel, setDraftLandParcel] = useState('');

  // Marketplace Category Filter
  const [marketCategoryFilter, setMarketCategoryFilter] = useState<'All' | 'Premium' | 'Tourism' | 'Commercial' | 'Civic'>('All');

  // Listing for Sale Form
  const [listPriceDalla, setListPriceDalla] = useState('');
  const [showListModal, setShowListModal] = useState(false);
  const [domainToList, setDomainToList] = useState<DomainRecord | null>(null);

  const [loadedDomains, setLoadedDomains] = useState<DomainRecord[]>([]);
  const [supportsPrimary, setSupportsPrimary] = useState(false);
  // Reverse handle the account currently points at, read from `bns.primaryDomain`.
  // Without this the "PRIMARY REVERSE HANDLE" badge had no way to be true.
  const [primaryDomainName, setPrimaryDomainName] = useState<string | null>(null);
  // Clearing the reverse handle removes it for every app that reads it, so it
  // goes through a confirm rather than firing on one tap.
  const [confirmClearPrimary, setConfirmClearPrimary] = useState(false);
  const [isClearingPrimary, setIsClearingPrimary] = useState(false);
  // Hosting detail per domain, from `bns.hostedWebsites`. `getUserDomains` only
  // carries the content hash, so size and payment state are read separately.
  const [hostingDetails, setHostingDetails] = useState<
    Record<string, HostedWebsite | null>
  >({});

  // Derived, not synced: when the wallet disconnects the portfolio empties out
  // without the effect having to setState.
  const myDomains = selectedAccount?.address ? loadedDomains : [];

  const [marketListings, setMarketListings] = useState<MarketListing[]>([]);

  // Real portfolio. This used to be a hardcoded list of two domains that no
  // account owned, complete with invented DIDs, parcel ids and IPFS CIDs.
  const loadDomains = async () => {
    if (!selectedAccount?.address) return;
    try {
      const domains = await getUserDomains(selectedAccount.address);
      setLoadedDomains(domains.map(toDomainRecord));
    } catch (error) {
      console.error('Failed to load domains:', error);
      setLoadedDomains([]);
    }
  };

  useEffect(() => {
    const address = selectedAccount?.address;
    if (!address) return;

    let cancelled = false;
    getUserDomains(address)
      .then((domains) => {
        if (!cancelled) setLoadedDomains(domains.map(toDomainRecord));
      })
      .catch((error) => {
        console.error('Failed to load domains:', error);
        if (!cancelled) setLoadedDomains([]);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedAccount?.address]);

  useEffect(() => {
    getMarketplaceListings()
      .then((listings) => setMarketListings(listings.map(toMarketListing)))
      .catch((error) => {
        console.error('Failed to load listings:', error);
        setMarketListings([]);
      });
  }, []);

  // The action is only offered when the connected chain actually exposes it.
  useEffect(() => {
    let cancelled = false;
    supportsPrimaryDomain()
      .then((supported) => {
        if (!cancelled) setSupportsPrimary(supported);
      })
      .catch(() => {
        if (!cancelled) setSupportsPrimary(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Which name this account answers to. Keyed on the portfolio so that a
  // `set_primary_domain` write — which reloads the portfolio — also refreshes it.
  // The disconnected case is derived at render (`activePrimaryDomain`), not reset
  // here, so the effect never writes state synchronously.
  useEffect(() => {
    const address = selectedAccount?.address;
    if (!address) return;

    let cancelled = false;
    getPrimaryDomain(address)
      .then((name) => {
        if (!cancelled) setPrimaryDomainName(name);
      })
      .catch((error) => {
        console.error('Failed to read primary domain:', error);
        if (!cancelled) setPrimaryDomainName(null);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedAccount?.address, loadedDomains]);

  // Hosting subscription detail for every owned name. A domain with no entry has
  // never paid for hosting, which is different from hosting that has lapsed.
  // Stale entries are harmless: the map below only iterates owned domains.
  useEffect(() => {
    if (loadedDomains.length === 0) return;

    let cancelled = false;
    const names = loadedDomains.map((domain) => `${domain.name}${domain.tld}`);

    Promise.all(names.map((name) => getHostedWebsite(name).catch(() => null)))
      .then((results) => {
        if (cancelled) return;
        setHostingDetails(
          Object.fromEntries(names.map((name, index) => [name, results[index]]))
        );
      })
      .catch((error) => {
        console.error('Failed to read hosting detail:', error);
        if (!cancelled) setHostingDetails({});
      });

    return () => {
      cancelled = true;
    };
  }, [loadedDomains]);

  const currentDomain = myDomains[selectedDomainIndex] || myDomains[0];

  // Derived, not synced: dropping the wallet must not leave a stale reverse handle.
  const activePrimaryDomain = selectedAccount?.address ? primaryDomainName : null;

  /** Whether a portfolio entry is the reverse handle the account points at. */
  const isPrimaryDomain = (domain: DomainRecord): boolean =>
    activePrimaryDomain === `${domain.name}${domain.tld}`;

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
    addNotification({ type: 'success', message: `Copied to clipboard: ${text.slice(0, 16)}...` });
  };

  // Registry availability for the searched name. `bns.domainRegistry` is the only
  // authority on whether a name is free: checking only the user's own domains and
  // the loaded marketplace listings reported every other registered name as available.
  const [registryAnswer, setRegistryAnswer] = useState<{ domain: string; free: boolean } | null>(null);
  const [takenDomain, setTakenDomain] = useState<Domain | null>(null);
  // Public text records for a name the searcher does not own. `getDomain` reads
  // the registry record, which carries no records; they live in `domainResolution`.
  const [takenDomainRecords, setTakenDomainRecords] = useState<Array<{
    key: string;
    value: string;
  }>>([]);

  useEffect(() => {
    const clean = searchName.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!clean) return;
    const full = `${clean}${selectedTld}`;
    let cancelled = false;
    isDomainAvailable(full)
      .then((free) => {
        if (!cancelled) setRegistryAnswer({ domain: full, free });
      })
      .catch(() => {
        // An unanswerable query is not "taken": drop the answer so the guard
        // below treats the name as unknown and claims nothing about it.
        if (!cancelled) setRegistryAnswer(null);
      });
    return () => {
      cancelled = true;
    };
  }, [searchName, selectedTld]);

  // Ownership detail for a name the registry reports as taken. The availability
  // probe only answers free/taken, so without this the UI can say a name is gone
  // but never who holds it or until when. The fetched record is matched against
  // the searched name at render, so no reset is needed when the name changes.
  useEffect(() => {
    if (!registryAnswer || registryAnswer.free) return;

    let cancelled = false;
    Promise.all([
      getDomain(registryAnswer.domain),
      getTextRecords(registryAnswer.domain).catch(() => []),
    ])
      .then(([domain, records]) => {
        if (cancelled) return;
        setTakenDomain(domain);
        setTakenDomainRecords(records);
      })
      .catch((error) => {
        console.error('Failed to read domain detail:', error);
        if (!cancelled) {
          setTakenDomain(null);
          setTakenDomainRecords([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [registryAnswer]);

  const searchAvailability = useMemo(() => {
    const clean = searchName.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!clean) return null;
    // Never claim availability for a name the registry has not answered for yet.
    if (registryAnswer?.domain !== `${clean}${selectedTld}`) return null;

    const isMarket = marketListings.some((m) => m.name === clean && m.tld === selectedTld);
    const isReserved = ['government', 'police', 'centralbank', 'customs', 'defense'].includes(clean);

    return {
      name: clean,
      tld: selectedTld,
      available: registryAnswer.free && !isMarket && !isReserved,
      isReserved,
      standardPrice: domainPrice(0, `${clean}${selectedTld}`),
    };
  }, [searchName, selectedTld, marketListings, registryAnswer]);

  // Ownership detail, only when it describes the name currently searched. The
  // fetch is async, so a stale record from the previous query must not be shown.
  const searchedDomainDetail =
    takenDomain && takenDomain.name === registryAnswer?.domain ? takenDomain : null;

  // Handle Domain Registration
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchAvailability || !searchAvailability.available || !selectedAccount?.address) return;

    setIsRegistering(true);
    try {
      const res = await registerDomain(
        selectedAccount.address,
        `${searchAvailability.name}${selectedTld}`,
        regTier,
      );
      addNotification({
        type: 'success',
        message: `Registered ${res.domain}: ${res.hash.slice(0, 16)}… (cost ${res.cost}).`,
      });
      setSearchName('');
      setActiveTab('my-domains');
    } catch (err) {
      addNotification({ type: 'error', message: `Registration failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setIsRegistering(false);
    }
  };

  // The capability probe gates the button below rather than letting it fail.
  const handleSetPrimary = async (index: number) => {
    const domain = myDomains[index];
    if (!domain || !selectedAccount?.address) return;

    try {
      await setPrimaryDomain(selectedAccount.address, `${domain.name}${domain.tld}`);
      addNotification({
        type: 'success',
        message: `${domain.name}${domain.tld} is now your primary reverse handle.`,
      });
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to set primary domain.',
      });
    }
  };

  // Handle Add Subdomain
  const handleAddSubdomain = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPrefix = newSubdomainPrefix.toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!cleanPrefix || !currentDomain || !selectedAccount?.address) return;

    setIsAddingSubdomain(true);
    const parent = `${currentDomain.name}${currentDomain.tld}`;
    try {
      await createSubdomain(selectedAccount.address, parent, cleanPrefix);
      addNotification({
        type: 'success',
        message: `Created ${cleanPrefix}.${parent} on chain.`,
      });
      setNewSubdomainPrefix('');
      await loadDomains();
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to create subdomain.',
      });
    } finally {
      setIsAddingSubdomain(false);
    }
  };

  // Handle Add DNS Record
  const handleAddRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = newRecordValue.trim();
    const key = newRecordKey.trim();
    if (!key || !value || !currentDomain || !selectedAccount?.address) return;

    const domain = `${currentDomain.name}${currentDomain.tld}`;
    try {
      // The wallet address is a dedicated `set_resolution` target; everything else
      // is a free-form text record keyed by the record name.
      if (newRecordType === 'SS58') {
        await setDomainResolution(selectedAccount.address, domain, value);
        addNotification({
          type: 'success',
          message: `Resolved ${domain} to ${value} on chain.`,
        });
      } else {
        await setTextRecord(selectedAccount.address, domain, key, value);
        addNotification({
          type: 'success',
          message: `Anchored ${newRecordType} record [${key}] on ${domain}.`,
        });
      }
      setNewRecordKey('');
      setNewRecordValue('');
      await loadDomains();
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to write record.',
      });
    }
  };

  // Quick Anchor BelizeID
  //
  // Stored as a text record under `identity.w3c`. The DID is read back from the
  // connected identity rather than composed from a hardcoded suffix.
  const handleQuickAnchorBelizeID = () => {
    if (!currentDomain) return;
    const did = `did:belize:${selectedAccount?.address ?? ''}`;
    void anchorTextRecord('identity.w3c', did);
  };

  // Quick Anchor LandLedger Deed
  //
  // Anchors a parcel reference the user supplies; nothing is invented. Parcel ids
  // come from the LandLedger registry.
  const handleQuickAnchorLandLedger = () => {
    if (!currentDomain) return;
    const parcel = draftLandParcel.trim();
    if (!parcel) {
      addNotification({ type: 'error', message: 'Enter a LandLedger parcel id to anchor.' });
      return;
    }
    void anchorTextRecord('landledger.deed', parcel);
  };

  /** Shared helper: write a text record and refresh the domain from chain. */
  const anchorTextRecord = async (key: string, value: string) => {
    if (!currentDomain || !selectedAccount?.address) return;
    const domain = `${currentDomain.name}${currentDomain.tld}`;
    try {
      await setTextRecord(selectedAccount.address, domain, key, value);
      addNotification({ type: 'success', message: `Anchored ${key} on ${domain}.` });
      await loadDomains();
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : `Failed to anchor ${key}.`,
      });
    }
  };

  /** Remove the account's reverse handle. Destructive: every reader loses it. */
  const handleClearPrimaryDomain = async () => {
    if (!selectedAccount?.address) return;
    setIsClearingPrimary(true);
    try {
      await clearPrimaryDomain(selectedAccount.address);
      addNotification({
        type: 'success',
        message: 'Cleared the primary reverse handle on chain.',
      });
      setConfirmClearPrimary(false);
      await loadDomains();
    } catch (error) {
      // A rejected extrinsic is never reported as cleared.
      addNotification({
        type: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to clear the primary reverse handle.',
      });
    } finally {
      setIsClearingPrimary(false);
    }
  };

  // Handle hosted-content update.
  //
  // `update_hosting_content` takes a raw 32-byte digest, not a CID string, so the
  // field accepts a 0x-prefixed hex hash and is labelled as such.
  const handleUpdateIpfsCid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentDomain || !selectedAccount?.address) return;

    const raw = newIpfsCid.trim();
    if (!isContentHash(raw)) {
      addNotification({
        type: 'error',
        message: 'Enter a 32-byte content hash as 0x followed by 64 hex characters.',
      });
      return;
    }

    const domain = `${currentDomain.name}${currentDomain.tld}`;
    try {
      setIsUpdatingCid(true);
      await updateHostingContent(selectedAccount.address, domain, raw, '');
      addNotification({ type: 'success', message: `Hosted content updated for ${domain}.` });
      setNewIpfsCid('');
      await loadDomains();
    } catch (error) {
      addNotification({
        type: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to update hosted content. Hosting must be active first.',
      });
    } finally {
      setIsUpdatingCid(false);
    }
  };

  // Activate hosting for the selected domain. `activate_hosting` rejects a
  // domain that already has a record, so this form only renders when the read
  // returned none. Paid tiers charge the first month now.
  const handleActivateHosting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentDomain || !selectedAccount?.address) return;

    const raw = activateContentHash.trim();
    if (!isContentHash(raw)) {
      addNotification({
        type: 'error',
        message: 'Enter a 32-byte content hash as 0x followed by 64 hex characters.',
      });
      return;
    }

    const domain = `${currentDomain.name}${currentDomain.tld}`;
    try {
      setIsActivatingHosting(true);
      const res = await hostWebsite(
        selectedAccount.address,
        domain,
        raw,
        activateAutoRenew,
        activateTier,
      );
      addNotification({
        type: 'success',
        message: `Hosting activated for ${domain} (${res.hash.slice(0, 16)}…).`,
      });
      setActivateContentHash('');
      await loadDomains();
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to activate hosting.',
      });
    } finally {
      setIsActivatingHosting(false);
    }
  };

  // Handle Buy Marketplace Domain
  const handleBuyMarketDomain = async (item: MarketListing) => {
    if (!selectedAccount?.address) return;

    const fullName = `${item.name}${item.tld}`;
    try {
      await purchaseDomain(
        selectedAccount.address,
        fullName,
        BigInt(Math.floor(item.priceDalla * 1e12)).toString(),
      );
      addNotification({
        type: 'success',
        message: `Purchased ${fullName} on chain.`,
      });
      await loadDomains();
      setMarketListings((prev) => prev.filter((m) => !(m.name === item.name && m.tld === item.tld)));
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Purchase failed.',
      });
    }
  };

  // Handle List for Sale. `bns.listDomain` is the write; the listing the page
  // shows afterwards is re-read from `bns.domainListings`, never built locally.
  const handleListDomainForSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!domainToList || !listPriceDalla || !selectedAccount?.address) return;

    const price = parseFloat(listPriceDalla);
    if (isNaN(price) || price <= 0) {
      addNotification({ type: 'error', message: 'Please enter a valid price in DALLA' });
      return;
    }

    const fullName = `${domainToList.name}${domainToList.tld}`;
    try {
      await listDomainForSale(selectedAccount.address, fullName, listPriceDalla, 'DALLA');
      addNotification({
        type: 'success',
        message: `Listed ${fullName} on the P2P Marketplace for ${price} Ɗ.`,
      });
      setShowListModal(false);
      setListPriceDalla('');
      setDomainToList(null);
      const listings = await getMarketplaceListings();
      setMarketListings(listings.map(toMarketListing));
    } catch (error) {
      addNotification({
        type: 'error',
        message: error instanceof Error ? error.message : 'Failed to list domain.',
      });
    }
  };

  const filteredMarketListings = useMemo(() => {
    if (marketCategoryFilter === 'All') return marketListings;
    return marketListings.filter((m) => m.category === marketCategoryFilter);
  }, [marketListings, marketCategoryFilter]);

  if (!isConnected || !selectedAccount) {
    return (
      <ConnectWalletPrompt
        message="Connect your Maya Wallet to register and manage Belize Name Service (.bz, .caye, .belize) sovereign domains."
        fullScreen
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#030914] text-slate-100 flex flex-col font-sans pb-28 relative overflow-hidden selection:bg-cyan-500/30 selection:text-cyan-200">
      {/* Dynamic Ambient Background Glows */}
      <div className="fixed top-[-10%] left-[-10%] w-[500px] h-[500px] bg-gradient-to-br from-cyan-600/15 via-teal-900/10 to-transparent rounded-full blur-3xl pointer-events-none -z-10" />
      <div className="fixed top-[20%] right-[-10%] w-[600px] h-[600px] bg-gradient-to-bl from-blue-600/10 via-emerald-950/15 to-transparent rounded-full blur-3xl pointer-events-none -z-10" />
      <div className="fixed bottom-[-10%] left-[25%] w-[650px] h-[500px] bg-gradient-to-t from-teal-800/10 via-cyan-950/10 to-transparent rounded-full blur-3xl pointer-events-none -z-10" />

      {/* Header Bar */}
      <header className="sticky top-0 z-30 bg-[#030914]/80 backdrop-blur-2xl border-b border-cyan-500/15 shadow-lg shadow-cyan-950/20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link href="/">
              <button
                title="Return to Maya Wallet"
                className="p-2.5 bg-slate-900/80 hover:bg-slate-800 rounded-2xl text-slate-300 hover:text-cyan-300 transition-all border border-cyan-500/20 shadow-inner group"
              >
                <ArrowLeft size={20} weight="bold" className="group-hover:-translate-x-0.5 transition-transform" />
              </button>
            </Link>
            <div>
              <h1 className="text-lg sm:text-xl font-black text-white flex items-center gap-2.5 tracking-tight">
                <span className="p-1.5 rounded-xl bg-gradient-to-br from-cyan-500/20 to-teal-500/20 border border-cyan-500/30 text-cyan-400">
                  <Globe size={20} weight="bold" />
                </span>
                <span className="bg-gradient-to-r from-cyan-300 via-teal-200 to-emerald-300 bg-clip-text text-transparent">
                  Belize Name Service
                </span>
                <span className="text-xs font-mono font-bold text-cyan-400/80 bg-cyan-950/60 px-2 py-0.5 rounded-lg border border-cyan-500/30 hidden sm:inline-block">
                  .bz • .caye • .belize
                </span>
              </h1>
              <p className="text-xs text-slate-400 hidden sm:block">
                Sovereign Web3 Identifiers • Pakit IPFS DApp Hosting • DID & LandLedger Gateway
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="px-3 py-1.5 bg-cyan-950/60 text-cyan-300 border border-cyan-500/30 rounded-full text-xs font-bold font-mono flex items-center gap-2 shadow-[0_0_15px_rgba(6,182,212,0.15)]">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <ShieldCheck size={15} weight="fill" className="text-emerald-400" />
              BNS Consensus Anchored
            </span>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-7xl mx-auto w-full p-4 sm:p-6 lg:p-8 space-y-6 flex-1">
        {/* Metric Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: Registered Domains */}
          <div className="bg-slate-900/60 border border-cyan-500/20 hover:border-cyan-500/40 rounded-3xl p-5 shadow-xl shadow-cyan-950/10 backdrop-blur-xl space-y-3 transition-all">
            <div className="flex justify-between items-center text-slate-400 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-cyan-300/80">Active Domains</span>
              <div className="p-2 rounded-xl bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                <Globe size={18} weight="bold" />
              </div>
            </div>
            <div>
              <span className="text-2xl sm:text-3xl font-black font-mono text-white tracking-tight">
                {myDomains.length}
              </span>
              <span className="text-xs text-slate-400 ml-2 font-mono">Sovereign Names</span>
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-400 font-mono pt-1 border-t border-slate-800/80">
              <span>Total Subdomains:</span>
              <span className="text-cyan-300 font-bold">
                {myDomains.reduce((acc, d) => acc + d.subdomains.length, 0)} Active
              </span>
            </div>
          </div>

          {/* Card 2: Primary Web3 Handle */}
          <div className="bg-slate-900/60 border border-purple-500/20 hover:border-purple-500/40 rounded-3xl p-5 shadow-xl shadow-purple-950/10 backdrop-blur-xl space-y-3 transition-all">
            <div className="flex justify-between items-center text-slate-400 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-purple-300/80">Primary Citizen Handle</span>
              <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400 border border-purple-500/20">
                <Fingerprint size={18} weight="bold" />
              </div>
            </div>
            <div>
              <span className="text-2xl sm:text-3xl font-black font-mono text-purple-300 tracking-tight">
                {activePrimaryDomain ? splitDomain(activePrimaryDomain).name : 'None'}
                <span className="text-purple-400 text-lg">
                  {activePrimaryDomain ? splitDomain(activePrimaryDomain).tld : ''}
                </span>
              </span>
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-400 font-mono pt-1 border-t border-slate-800/80">
              <span>Reverse DID:</span>
              {activePrimaryDomain ? (
                <span className="text-emerald-400 font-bold flex items-center gap-1">
                  <CheckCircle size={13} weight="fill" /> Active Resolution
                </span>
              ) : (
                <span className="text-slate-500 flex items-center gap-1">
                  <X size={13} /> No handle set
                </span>
              )}
            </div>

            {confirmClearPrimary && activePrimaryDomain && (
              <div className="p-3 bg-slate-950 border border-rose-500/30 rounded-2xl space-y-2 text-[11px]">
                <p className="text-rose-200">
                  Clear {activePrimaryDomain}? Anything that resolves your address to a
                  name will stop working until you set a new one.
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => setConfirmClearPrimary(false)}
                    disabled={isClearingPrimary}
                    className="flex-1 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl transition-colors disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => void handleClearPrimaryDomain()}
                    disabled={isClearingPrimary}
                    className="flex-1 py-2 bg-rose-500 hover:bg-rose-400 text-slate-950 font-black rounded-xl transition-colors disabled:opacity-60"
                  >
                    {isClearingPrimary ? 'Clearing…' : 'Confirm'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Card 3: Decentralized IPFS Web Apps */}
          <div className="bg-slate-900/60 border border-emerald-500/20 hover:border-emerald-500/40 rounded-3xl p-5 shadow-xl shadow-emerald-950/10 backdrop-blur-xl space-y-3 transition-all">
            <div className="flex justify-between items-center text-slate-400 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-emerald-300/80">Pakit Hosted DApps</span>
              <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                <CloudArrowUp size={18} weight="bold" />
              </div>
            </div>
            <div>
              <span className="text-2xl sm:text-3xl font-black font-mono text-emerald-300 tracking-tight">
                {myDomains.filter((d) => d.hostedContentHash).length}
              </span>
              <span className="text-xs text-slate-400 ml-2 font-mono">Live Sites</span>
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-400 font-mono pt-1 border-t border-slate-800/80">
              <span>Decentralized Swarm:</span>
              <span className="text-emerald-400 font-bold">Pakit DAG Node</span>
            </div>
          </div>

          {/* Card 4: Base Registration Fee */}
          <div className="bg-slate-900/60 border border-amber-500/20 hover:border-amber-500/40 rounded-3xl p-5 shadow-xl shadow-amber-950/10 backdrop-blur-xl space-y-3 transition-all">
            <div className="flex justify-between items-center text-slate-400 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-amber-300/80">Base Registration</span>
              <div className="p-2 rounded-xl bg-amber-500/10 text-amber-400 border border-amber-500/20">
                <Coins size={18} weight="bold" />
              </div>
            </div>
            <div>
              <span className="text-2xl sm:text-3xl font-black font-mono text-amber-300 tracking-tight">
                10.00 Ɗ
              </span>
              <span className="text-xs text-slate-400 ml-1.5 font-mono">/ year</span>
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-400 font-mono pt-1 border-t border-slate-800/80">
              <span>Pegged Equivalent:</span>
              <span className="text-cyan-300 font-bold">50.00 bBZD</span>
            </div>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex bg-slate-900/70 border border-cyan-500/20 rounded-2xl p-1.5 overflow-x-auto text-xs font-bold gap-1.5 backdrop-blur-xl shadow-lg">
          {(
            [
              { id: 'my-domains', label: 'My Domains', icon: Globe },
              { id: 'register', label: 'Search & Register', icon: MagnifyingGlass },
              { id: 'dns-records', label: 'DNS & DID Records', icon: FileText },
              { id: 'hosting', label: 'Pakit IPFS Hosting', icon: CloudArrowUp },
              { id: 'marketplace', label: 'P2P Marketplace', icon: Storefront },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 min-w-[140px] py-3 px-4 rounded-xl transition-all whitespace-nowrap flex items-center justify-center gap-2 ${
                  isActive
                    ? 'bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 font-black shadow-lg shadow-cyan-500/20'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                }`}
              >
                <Icon size={16} weight={isActive ? 'bold' : 'regular'} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab 1: My Domains */}
        {activeTab === 'my-domains' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                <Globe size={16} className="text-cyan-400" />
                Your Registered Sovereign Domain Portfolio ({myDomains.length})
              </h2>
              <button
                onClick={() => setActiveTab('register')}
                className="px-3.5 py-1.5 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5"
              >
                <Plus size={14} weight="bold" /> Register New Name
              </button>
            </div>

            {myDomains.length === 0 && (
              <div className="bg-slate-900/40 border border-dashed border-slate-800 rounded-3xl p-10 text-center space-y-2 backdrop-blur-xl">
                <Globe size={30} className="mx-auto text-slate-600" />
                <p className="text-slate-300 text-sm font-bold">No domains registered</p>
                <p className="text-slate-500 text-xs font-mono">
                  This account owns no BNS names yet. Register one, or buy a listing
                  from the marketplace.
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {myDomains.map((d, index) => (
                <div
                  key={`${d.name}${d.tld}`}
                  className={`bg-slate-900/60 border ${
                    isPrimaryDomain(d)
                      ? 'border-cyan-500/40 shadow-xl shadow-cyan-950/30'
                      : 'border-slate-800 hover:border-cyan-500/30'
                  } rounded-3xl p-6 space-y-5 backdrop-blur-xl flex flex-col justify-between transition-all group`}
                >
                  <div className="space-y-4">
                    {/* Domain Title Bar */}
                    <div className="flex justify-between items-start border-b border-slate-800/80 pb-4">
                      <div>
                        <div className="flex items-center gap-2.5">
                          <span className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
                            <Globe size={22} weight="bold" />
                          </span>
                          <div>
                            <span className="font-black text-white text-xl font-mono tracking-tight">
                              {d.name}
                              <span className="text-cyan-400">{d.tld}</span>
                            </span>
                            <div className="flex items-center gap-2 mt-0.5">
                              {isPrimaryDomain(d) ? (
                                <span className="flex items-center gap-2">
                                  <span className="px-2 py-0.5 bg-gradient-to-r from-purple-500/20 to-indigo-500/20 text-purple-300 border border-purple-500/30 rounded-full text-[10px] font-bold font-mono flex items-center gap-1 shadow-[0_0_10px_rgba(168,85,247,0.2)]">
                                    <Sparkle size={12} weight="fill" /> PRIMARY REVERSE HANDLE
                                  </span>
                                  <button
                                    onClick={() => setConfirmClearPrimary(true)}
                                    disabled={isClearingPrimary}
                                    className="text-[10px] text-slate-400 hover:text-rose-300 underline font-mono transition-colors disabled:opacity-60"
                                  >
                                    {isClearingPrimary ? 'Clearing…' : 'Clear'}
                                  </button>
                                </span>
                              ) : supportsPrimary ? (
                                <button
                                  onClick={() => handleSetPrimary(index)}
                                  className="text-[10px] text-slate-400 hover:text-cyan-300 underline font-mono transition-colors"
                                >
                                  Set as Primary
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-500 font-mono">
                                  Primary handle: unsupported by this chain
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      <span className="px-3 py-1 bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 rounded-full text-[11px] font-bold font-mono flex items-center gap-1.5">
                        <Clock size={13} /> Expires {d.expires}
                      </span>
                    </div>

                    {/* Integrated Bindings & Anchors */}
                    <div className="space-y-2 bg-[#030914]/70 p-4 rounded-2xl border border-slate-800/90 font-mono text-xs">
                      {/* Substrate Address */}
                      <div className="flex justify-between items-center text-slate-400">
                        <span className="text-[11px]">Resolved SS58:</span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-200 font-bold">{d.resolvedAddress.slice(0, 12)}...{d.resolvedAddress.slice(-6)}</span>
                          <button
                            onClick={() => handleCopy(d.resolvedAddress, `ss58-${d.name}`)}
                            className="text-slate-400 hover:text-cyan-300 p-1 rounded transition-colors"
                            title="Copy Address"
                          >
                            {copiedKey === `ss58-${d.name}` ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                          </button>
                        </div>
                      </div>

                      {/* BelizeID Sovereign Passport Anchor */}
                      <div className="flex justify-between items-center text-slate-400 pt-1.5 border-t border-slate-800/50">
                        <span className="text-[11px] flex items-center gap-1">
                          <Fingerprint size={13} className="text-purple-400" /> BelizeID DID:
                        </span>
                        {d.didIdentifier ? (
                          <div className="flex items-center gap-1.5">
                            <Link href="/belizeid" className="text-purple-300 hover:text-purple-200 font-bold truncate max-w-[200px] underline decoration-purple-500/40">
                              {d.didIdentifier}
                            </Link>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              setSelectedDomainIndex(index);
                              handleQuickAnchorBelizeID();
                            }}
                            className="text-[10px] text-cyan-400 hover:underline"
                          >
                            + Bind BelizeID DID
                          </button>
                        )}
                      </div>

                      {/* LandLedger Title Deed Anchor */}
                      <div className="flex justify-between items-center text-slate-400 pt-1.5 border-t border-slate-800/50">
                        <span className="text-[11px] flex items-center gap-1">
                          <ShieldCheck size={13} className="text-teal-400" /> LandLedger Deed:
                        </span>
                        {d.landLedgerParcelId ? (
                          <div className="flex items-center gap-1.5">
                            <Link href="/landledger" className="text-teal-300 hover:text-teal-200 font-bold truncate max-w-[200px] underline decoration-teal-500/40">
                              {d.landLedgerParcelId}
                            </Link>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              setSelectedDomainIndex(index);
                              handleQuickAnchorLandLedger();
                            }}
                            className="text-[10px] text-cyan-400 hover:underline"
                          >
                            + Anchor Land Deed
                          </button>
                        )}
                      </div>

                      {/* IPFS Website CID */}
                      <div className="flex justify-between items-center text-slate-400 pt-1.5 border-t border-slate-800/50">
                        <span className="text-[11px] flex items-center gap-1">
                          <CloudArrowUp size={13} className="text-emerald-400" /> Pakit IPFS DApp:
                        </span>
                        {d.hostedContentHash ? (
                          <span className="text-emerald-400 font-bold">{d.hostedContentHash.slice(0, 14)}...</span>
                        ) : (
                          <span className="text-slate-500 text-[10px]">No website linked</span>
                        )}
                      </div>
                    </div>

                    {/* Subdomains Chips */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 text-[10px] uppercase font-bold tracking-wider">
                          Active Subdomains ({d.subdomains.length})
                        </span>
                        <button
                          onClick={() => {
                            setSelectedDomainIndex(index);
                            setActiveTab('dns-records');
                          }}
                          className="text-[10px] text-cyan-400 hover:underline font-mono"
                        >
                          + Create Subdomain
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {d.subdomains.length > 0 ? (
                          d.subdomains.map((sub) => (
                            <span
                              key={sub}
                              className="px-2.5 py-1 bg-slate-800/80 border border-slate-700/60 rounded-xl text-cyan-300 text-[11px] font-mono hover:border-cyan-500/40 transition-colors"
                            >
                              {sub}
                            </span>
                          ))
                        ) : (
                          <span className="text-slate-500 text-xs italic font-mono">No subdomains created yet.</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Actions Grid */}
                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-800/80">
                    <button
                      onClick={() => {
                        setSelectedDomainIndex(index);
                        setActiveTab('dns-records');
                      }}
                      className="py-2.5 px-3 bg-slate-800 hover:bg-slate-700/80 text-slate-200 hover:text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all border border-slate-700/50"
                    >
                      <FileText size={15} /> Records
                    </button>
                    <button
                      onClick={() => {
                        setSelectedDomainIndex(index);
                        setActiveTab('hosting');
                      }}
                      className="py-2.5 px-3 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all border border-emerald-500/30"
                    >
                      <CloudArrowUp size={15} weight="bold" /> IPFS Web
                    </button>
                    <button
                      onClick={() => {
                        setDomainToList(d);
                        setShowListModal(true);
                      }}
                      className="py-2.5 px-3 bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all border border-purple-500/30"
                    >
                      <Storefront size={15} weight="bold" /> List P2P
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab 2: Live Sovereign Name Search & Registrar */}
        {activeTab === 'register' && (
          <div className="max-w-2xl mx-auto bg-slate-900/60 border border-cyan-500/20 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl backdrop-blur-xl">
            <div>
              <h3 className="text-lg font-black text-white flex items-center gap-2.5 tracking-tight">
                <span className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
                  <MagnifyingGlass size={22} weight="bold" />
                </span>
                Live Sovereign Name Search & Registrar
              </h3>
              <p className="text-slate-400 text-xs mt-1">
                Claim your sovereign .bz, .caye, or .belize Web3 domain directly on BelizeChain consensus.
              </p>
            </div>

            <form onSubmit={handleRegister} className="space-y-5 text-xs">
              <div>
                <label className="text-slate-400 uppercase font-bold mb-1.5 block text-[11px] tracking-wider">
                  Domain Name
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      required
                      placeholder="e.g. belmopan, reef, mybiz"
                      value={searchName}
                      onChange={(e) => setSearchName(e.target.value)}
                      className="w-full bg-[#030914] border border-cyan-500/30 rounded-2xl p-4 text-sm text-white font-mono placeholder:text-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-500/20 shadow-inner"
                    />
                  </div>
                  <select
                    value={selectedTld}
                    onChange={(e) => setSelectedTld(e.target.value as any)}
                    className="bg-[#030914] border border-cyan-500/30 rounded-2xl px-4 py-3 text-sm font-bold text-cyan-300 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value=".bz">.bz (Belize Sovereign)</option>
                    <option value=".caye">.caye (Islands & Tourism)</option>
                    <option value=".belize">.belize (National Civic)</option>
                  </select>
                </div>
              </div>

              {/* Live Availability Feedback Banner */}
              {searchAvailability && (
                <div
                  className={`p-4 rounded-2xl border transition-all ${
                    searchAvailability.available
                      ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.15)]'
                      : 'bg-rose-950/30 border-rose-500/40 text-rose-300 shadow-[0_0_20px_rgba(244,63,94,0.15)]'
                  } space-y-2`}
                >
                  <div className="flex justify-between items-center font-mono">
                    <span className="font-black text-base">
                      {searchAvailability.name}
                      <span className="text-cyan-300">{searchAvailability.tld}</span>
                    </span>
                    <span className="text-xs font-bold px-2.5 py-1 rounded-full border border-current bg-black/20">
                      {searchAvailability.available
                        ? 'AVAILABLE FOR REGISTRATION'
                        : searchAvailability.isReserved
                        ? 'RESERVED GOVERNMENT DOMAIN'
                        : 'ALREADY REGISTERED ON CHAIN'}
                    </span>
                  </div>
                  {searchAvailability.available && (
                    <div className="flex justify-between items-center text-[11px] text-slate-300 pt-1 border-t border-emerald-500/20">
                      <span>One-time registration fee, permanent ownership</span>
                      <span>Standard: <strong className="text-emerald-300">{searchAvailability.standardPrice.toLocaleString()}.00 Ɗ</strong></span>
                    </div>
                  )}
                  {!searchAvailability.available && searchedDomainDetail && (
                    <div className="space-y-1.5 text-[11px] text-slate-300 pt-1 border-t border-rose-500/20">
                      <div className="flex justify-between items-center gap-3">
                        <span>Holder</span>
                        <span className="font-mono text-rose-200 break-all text-right">
                          {searchedDomainDetail.owner}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-3">
                        <span>Registered at block</span>
                        <span className="font-mono text-white">
                          {searchedDomainDetail.registrationDate
                            ? `#${searchedDomainDetail.registrationDate.toLocaleString()}`
                            : 'Unknown'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-3">
                        <span>Held until</span>
                        <span className="font-mono text-white">
                          {/* `lockedUntil` is a block number; unset means perpetual. */}
                          {searchedDomainDetail.expiryDate
                            ? `#${searchedDomainDetail.expiryDate.toLocaleString()}`
                            : 'Perpetual'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-3">
                        <span>Resolves to</span>
                        <span className="font-mono text-cyan-300 break-all text-right">
                          {searchedDomainDetail.resolvedAddress ?? 'No resolution set'}
                        </span>
                      </div>
                      <div className="pt-1.5 border-t border-rose-500/10 space-y-1">
                        <span className="text-slate-400 block">Public records</span>
                        {takenDomainRecords.length === 0 ? (
                          <span className="text-slate-500 font-mono">
                            The holder has published none.
                          </span>
                        ) : (
                          takenDomainRecords.map((record) => (
                            <div
                              key={`${record.key}:${record.value}`}
                              className="flex justify-between gap-3"
                            >
                              <span className="text-slate-400 font-mono shrink-0">
                                {record.key}
                              </span>
                              <span className="text-cyan-300 font-mono break-all text-right">
                                {record.value}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Registration Tier Selector */}
              <div>
                <label className="text-slate-400 uppercase font-bold mb-1.5 block text-[11px] tracking-wider">
                  Registration Tier
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {DOMAIN_TIERS.map((entry) => (
                    <button
                      key={entry.tier}
                      type="button"
                      onClick={() => setRegTier(entry.tier)}
                      className={`py-3 px-2 rounded-2xl font-bold text-xs border transition-all ${
                        regTier === entry.tier
                          ? 'bg-gradient-to-r from-cyan-500 to-teal-500 text-slate-950 font-black border-cyan-400 shadow-md shadow-cyan-500/20'
                          : 'bg-[#030914] border-slate-800 text-slate-400 hover:text-white hover:border-cyan-500/30'
                      }`}
                    >
                      <span className="block">{entry.label}</span>
                      <span className="block text-[10px] font-mono">
                        {domainPrice(entry.tier, `${searchAvailability?.name ?? ''}${selectedTld}`).toLocaleString()} Ɗ
                      </span>
                    </button>
                  ))}
                </div>
                {regTier === 3 && (
                  <p className="text-[10px] text-amber-300/80 mt-1.5 font-mono">
                    Verified tier requires KYC level 3 — the chain rejects it otherwise.
                  </p>
                )}
              </div>

              {/* Price Calculation Box */}
              <div className="bg-[#030914] p-4 rounded-2xl border border-cyan-500/20 space-y-2 font-mono text-[11px]">
                <div className="flex justify-between text-slate-400">
                  <span>
                    {DOMAIN_TIERS.find((entry) => entry.tier === regTier)?.label} tier,{' '}
                    {`${searchAvailability?.name ?? ''}${selectedTld}`.length} characters:
                  </span>
                  <span className="text-emerald-400 font-black text-sm">
                    {domainPrice(regTier, `${searchAvailability?.name ?? ''}${selectedTld}`).toLocaleString()}.00 Ɗ
                  </span>
                </div>
                <p className="text-slate-500 text-[10px]">
                  Charged once. Ownership has no expiry on chain, and the fee goes to the treasury.
                </p>
              </div>

              <button
                type="submit"
                disabled={isRegistering || !searchAvailability || !searchAvailability.available}
                className="w-full py-4 bg-gradient-to-r from-cyan-500 via-teal-400 to-emerald-400 hover:from-cyan-400 hover:to-emerald-300 disabled:opacity-40 text-slate-950 font-black rounded-2xl text-xs uppercase tracking-wider transition-all shadow-xl shadow-cyan-500/25 flex items-center justify-center gap-2"
              >
                {isRegistering ? (
                  <>
                    <ArrowsClockwise size={16} className="animate-spin" /> Anchoring to BelizeChain Consensus...
                  </>
                ) : (
                  <>
                    <CheckCircle size={16} weight="bold" /> Register {searchName || 'Domain'}{selectedTld}
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        {/* Tab 3: DNS & DID Records */}
        {activeTab === 'dns-records' && currentDomain && (
          <div className="bg-slate-900/60 border border-cyan-500/20 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl backdrop-blur-xl text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-black text-white flex items-center gap-2.5 tracking-tight">
                  <span className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
                    <FileText size={22} weight="bold" />
                  </span>
                  DNS, DID & RWA Record Manager
                </h3>
                <p className="text-slate-400 mt-1 text-xs">
                  Configure Substrate addresses, W3C DIDs, LandLedger deeds, and IPFS CIDs for{' '}
                  <span className="text-cyan-300 font-mono font-bold">
                    {currentDomain.name}
                    {currentDomain.tld}
                  </span>
                </p>
              </div>

              {/* Domain Selector */}
              <div className="flex items-center gap-2">
                <span className="text-slate-400 font-mono text-xs">Domain:</span>
                <select
                  value={selectedDomainIndex}
                  onChange={(e) => setSelectedDomainIndex(parseInt(e.target.value))}
                  className="bg-[#030914] border border-cyan-500/30 rounded-xl p-2.5 text-xs text-cyan-300 font-mono font-bold focus:border-cyan-400 focus:outline-none"
                >
                  {myDomains.map((d, i) => (
                    <option key={`${d.name}${d.tld}`} value={i}>
                      {d.name}{d.tld}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Quick Anchor Action Bar */}
            <div className="flex flex-wrap gap-2.5 p-3.5 bg-[#030914]/80 rounded-2xl border border-cyan-500/20 items-center justify-between">
              <span className="text-slate-300 font-bold text-xs flex items-center gap-1.5">
                <Lightning size={16} className="text-amber-400" weight="fill" /> Quick Sovereign Anchors:
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleQuickAnchorBelizeID}
                  className="px-3 py-1.5 bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/30 text-purple-300 rounded-xl font-bold text-[11px] flex items-center gap-1.5 transition-all"
                >
                  <Fingerprint size={14} weight="bold" /> Bind BelizeID Passport
                </button>
                <input
                  type="text"
                  value={draftLandParcel}
                  onChange={(e) => setDraftLandParcel(e.target.value)}
                  placeholder="LandLedger parcel id"
                  className="w-44 bg-slate-900 border border-slate-800 rounded-xl px-3 py-1.5 text-[11px] text-white font-mono focus:border-teal-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleQuickAnchorLandLedger}
                  disabled={!draftLandParcel.trim()}
                  className="px-3 py-1.5 bg-teal-500/15 hover:bg-teal-500/25 disabled:opacity-40 border border-teal-500/30 text-teal-300 rounded-xl font-bold text-[11px] flex items-center gap-1.5 transition-all"
                >
                  <ShieldCheck size={14} weight="bold" /> Anchor Land Deed
                </button>
              </div>
            </div>

            {/* Current Records Table */}
            <div className="space-y-3">
              <span className="text-slate-400 font-bold uppercase tracking-wider text-[10px] block">
                Active Consensus Records ({currentDomain.records.length})
              </span>
              <div className="overflow-x-auto rounded-2xl border border-slate-800">
                <table className="w-full text-left font-mono">
                  <thead>
                    <tr className="text-slate-500 bg-slate-950/80 border-b border-slate-800 text-[10px] uppercase">
                      <th className="p-3.5">Type</th>
                      <th className="p-3.5">Key / Protocol</th>
                      <th className="p-3.5">Value / Target Identifier</th>
                      <th className="p-3.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 bg-[#030914]">
                    {currentDomain.records.map((rec, idx) => (
                      <tr key={idx} className="hover:bg-slate-900/50 transition-colors">
                        <td className="p-3.5">
                          <span className={`px-2.5 py-1 rounded-md text-[10px] font-black border ${
                            rec.type === 'DID'
                              ? 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                              : rec.type === 'RWA'
                              ? 'bg-teal-500/15 text-teal-300 border-teal-500/30'
                              : rec.type === 'SS58'
                              ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                              : rec.type === 'TXT_IPFS'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                          }`}>
                            {rec.type}
                          </span>
                        </td>
                        <td className="p-3.5 text-slate-200 font-bold">{rec.key}</td>
                        <td className="p-3.5 text-slate-300 truncate max-w-md">{rec.value}</td>
                        <td className="p-3.5 text-right">
                          <button
                            onClick={() => {
                              if (!currentDomain || !selectedAccount?.address) return;
                              const domain = `${currentDomain.name}${currentDomain.tld}`;
                              removeTextRecord(selectedAccount.address, domain, rec.key)
                                .then(() => {
                                  addNotification({
                                    type: 'success',
                                    message: `Removed record ${rec.key}.`,
                                  });
                                  return loadDomains();
                                })
                                .catch((error: unknown) => {
                                  addNotification({
                                    type: 'error',
                                    message:
                                      error instanceof Error
                                        ? error.message
                                        : 'Failed to remove record.',
                                  });
                                });
                            }}
                            className="p-1.5 hover:bg-rose-500/20 text-rose-400 rounded-lg transition-colors"
                            title="Remove Record"
                          >
                            <X size={15} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Add New Record Form */}
            <form onSubmit={handleAddRecord} className="bg-[#030914] p-5 rounded-2xl border border-cyan-500/20 space-y-4">
              <span className="font-bold text-white text-xs block">Add New DNS / DID / RWA Record</span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-slate-400 uppercase font-semibold mb-1 block text-[10px]">Record Type</label>
                  <select
                    value={newRecordType}
                    onChange={(e) => setNewRecordType(e.target.value as any)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white focus:border-cyan-400 focus:outline-none font-mono"
                  >
                    <option value="TXT">TXT (Custom Text / Email)</option>
                    <option value="SS58">SS58 (Crypto Address)</option>
                    <option value="DID">DID (W3C Sovereign Identity)</option>
                    <option value="RWA">RWA (LandLedger Title Deed)</option>
                    <option value="IPFS">IPFS (Pakit CID)</option>
                    <option value="A">A (IPv4)</option>
                    <option value="CNAME">CNAME (Alias)</option>
                  </select>
                </div>

                <div>
                  <label className="text-slate-400 uppercase font-semibold mb-1 block text-[10px]">Record Key / Host</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. twitter, email, crypto.eth"
                    value={newRecordKey}
                    onChange={(e) => setNewRecordKey(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white font-mono focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-slate-400 uppercase font-semibold mb-1 block text-[10px]">Record Value</label>
                  <input
                    type="text"
                    required
                    placeholder="Target address, DID or value..."
                    value={newRecordValue}
                    onChange={(e) => setNewRecordValue(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white font-mono focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="py-3 px-6 bg-gradient-to-r from-cyan-500 to-teal-500 hover:from-cyan-400 hover:to-teal-400 text-slate-950 font-black rounded-xl text-xs flex items-center gap-2 transition-all shadow-md shadow-cyan-500/20"
              >
                <Plus size={16} weight="bold" /> Anchor Record to Domain
              </button>
            </form>

            {/* Subdomain Management */}
            <div className="bg-[#030914] p-5 rounded-2xl border border-cyan-500/20 space-y-4">
              <span className="font-bold text-white text-xs block">
                Manage Subdomains for {currentDomain.name}{currentDomain.tld}
              </span>
              <form onSubmit={handleAddSubdomain} className="flex gap-2">
                <div className="flex-1 flex items-center bg-slate-900 border border-slate-800 rounded-xl px-3 text-xs">
                  <input
                    type="text"
                    required
                    placeholder="e.g. pay, api, vault"
                    value={newSubdomainPrefix}
                    onChange={(e) => setNewSubdomainPrefix(e.target.value)}
                    className="bg-transparent border-none text-white font-mono focus:outline-none flex-1 py-3"
                  />
                  <span className="text-cyan-400 font-mono font-bold">
                    .{currentDomain.name}{currentDomain.tld}
                  </span>
                </div>
                <button
                  type="submit"
                  disabled={isAddingSubdomain || !newSubdomainPrefix.trim()}
                  className="px-6 py-3 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-black rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-md"
                >
                  <Plus size={16} weight="bold" />
                  {isAddingSubdomain ? 'Creating...' : 'Create Subdomain'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Tab 4: IPFS Web Hosting */}
        {activeTab === 'hosting' && currentDomain && (
          <div className="bg-slate-900/60 border border-cyan-500/20 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl backdrop-blur-xl text-xs">
            <div>
              <h3 className="text-lg font-black text-white flex items-center gap-2.5 tracking-tight">
                <span className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
                  <CloudArrowUp size={22} weight="bold" />
                </span>
                Decentralized Pakit IPFS Website Hosting
              </h3>
              <p className="text-slate-400 text-xs mt-1">
                Link your sovereign BNS domain directly to frontend IPFS directory CIDs stored across the Pakit node network.
              </p>
            </div>

            <div className="space-y-4">
              {myDomains.map((d, i) => {
                const hosting = hostingDetails[`${d.name}${d.tld}`];
                return (
                <div
                  key={`${d.name}${d.tld}`}
                  className="bg-[#030914] p-5 rounded-2xl border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-emerald-500/30 transition-colors"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <span className="font-black text-white text-base font-mono">
                        {d.name}{d.tld}
                      </span>
                      {d.hostedContentHash ? (
                        <span className="px-2.5 py-0.5 bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 rounded-full text-[10px] font-bold flex items-center gap-1">
                          <CheckCircle size={12} weight="fill" /> Hosting Active
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 bg-slate-800 text-slate-300 rounded-full text-[10px]">
                          Hosting Inactive
                        </span>
                      )}
                    </div>
                    {d.hostedContentHash && (
                      // The chain stores a raw 32-byte content digest, not an IPFS
                      // CID, so there is no gateway URL to link to.
                      <p className="text-slate-400 text-xs font-mono">
                        Content hash:{' '}
                        <span className="text-cyan-300 break-all">{d.hostedContentHash}</span>
                      </p>
                    )}
                    {hosting && (
                      <p className="text-slate-500 text-[11px] font-mono">
                        {/* `sizeBytes` is the stored payload the node will serve. */}
                        {formatBytes(hosting.sizeBytes)} stored
                        {hosting.updatedAt > 0 && (
                          <> · paid at block #{hosting.updatedAt.toLocaleString()}</>
                        )}
                      </p>
                    )}
                  </div>

                  <div className="flex gap-2">
                    {hosting && (
                      <button
                        onClick={() => {
                          setNewIpfsCid(d.hostedContentHash || '');
                          setSelectedDomainIndex(i);
                        }}
                        className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-xl text-xs transition-all border border-slate-700/50"
                      >
                        Update Content Hash
                      </button>
                    )}
                  </div>
                </div>
                );
              })}
            </div>

            {/* Activate hosting on a name with no record; otherwise update its content */}
            {hostingDetails[`${currentDomain.name}${currentDomain.tld}`] ? (
              <form onSubmit={handleUpdateIpfsCid} className="bg-[#030914] p-5 rounded-2xl border border-emerald-500/20 space-y-4">
                <span className="font-bold text-white text-xs block">
                  Update hosted content for {currentDomain.name}{currentDomain.tld}
                </span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    placeholder="0x + 64 hex characters (32-byte content hash)"
                    value={newIpfsCid}
                    onChange={(e) => setNewIpfsCid(e.target.value)}
                    className="flex-1 bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white font-mono focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isUpdatingCid || !newIpfsCid.trim()}
                    className="px-6 py-3 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-black rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-md"
                  >
                    <CloudArrowUp size={16} weight="bold" />
                    {isUpdatingCid ? 'Updating…' : 'Publish to Domain'}
                  </button>
                </div>

                <p className="text-slate-400 text-[11px] font-mono leading-relaxed">
                  The pallet stores a raw 32-byte digest, not an IPFS CID.
                </p>
              </form>
            ) : (
              <form onSubmit={handleActivateHosting} className="bg-[#030914] p-5 rounded-2xl border border-emerald-500/20 space-y-4">
                <span className="font-bold text-white text-xs block">
                  Activate hosting for {currentDomain.name}{currentDomain.tld}
                </span>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {HOSTING_TIERS.map((option) => (
                    <button
                      type="button"
                      key={option.tier}
                      onClick={() => setActivateTier(option.tier)}
                      className={`px-3 py-2.5 rounded-xl border text-left transition-all ${
                        activateTier === option.tier
                          ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-emerald-500/30'
                      }`}
                    >
                      <span className="font-bold block">{option.label}</span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {option.monthlyFee === 0 ? 'no monthly fee' : `${option.monthlyFee} Ɗ / month`}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    placeholder="0x + 64 hex characters (32-byte content hash)"
                    value={activateContentHash}
                    onChange={(e) => setActivateContentHash(e.target.value)}
                    className="flex-1 bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-white font-mono focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isActivatingHosting || !activateContentHash.trim()}
                    className="px-6 py-3 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-black rounded-xl text-xs flex items-center gap-1.5 transition-all shadow-md"
                  >
                    <CloudArrowUp size={16} weight="bold" />
                    {isActivatingHosting ? 'Activating…' : 'Activate Hosting'}
                  </button>
                </div>

                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={activateAutoRenew}
                    onChange={(e) => setActivateAutoRenew(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>
                    Set the auto-renew flag (stored on chain; nothing renews
                    automatically yet — renew before expiry)
                  </span>
                </label>

                <p className="text-slate-400 text-[11px] font-mono leading-relaxed">
                  Paid tiers charge the first month now (10 / 50 / 200 Ɗ) and expire
                  after 432,000 blocks (~30 days); the Free tier never lapses. The
                  pallet stores a raw 32-byte digest, not an IPFS CID.
                </p>
              </form>
            )}
          </div>
        )}

        {/* Tab 5: P2P Marketplace */}
        {activeTab === 'marketplace' && (
          <div className="bg-slate-900/60 border border-cyan-500/20 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl backdrop-blur-xl text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-black text-white flex items-center gap-2.5 tracking-tight">
                  <span className="p-2 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-400">
                    <Storefront size={22} weight="bold" />
                  </span>
                  BNS Sovereign Domain Marketplace
                </h3>
                <p className="text-slate-400 text-xs mt-1">
                  Trade Belizean domains and national commercial handles — payment
                  and ownership settle in one transaction.
                </p>
              </div>

              {/* Category Filter Pills */}
              <div className="flex flex-wrap gap-1.5 bg-[#030914] p-1.5 rounded-2xl border border-slate-800">
                {(['All', 'Premium', 'Tourism', 'Commercial', 'Civic'] as const).map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setMarketCategoryFilter(cat)}
                    className={`px-3 py-1.5 rounded-xl font-bold text-[11px] transition-all ${
                      marketCategoryFilter === cat
                        ? 'bg-purple-500 text-white font-black shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredMarketListings.map((item) => (
                <div
                  key={`${item.name}${item.tld}`}
                  className="bg-[#030914] p-5 rounded-3xl border border-slate-800 hover:border-purple-500/40 space-y-4 transition-all shadow-lg flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="font-black text-white text-lg font-mono block tracking-tight">
                          {item.name}
                          <span className="text-cyan-400">{item.tld}</span>
                        </span>
                        <span className="text-slate-500 text-[10px] font-mono">Seller: {item.seller}</span>
                      </div>
                      <span className="px-2.5 py-1 bg-purple-500/15 text-purple-300 border border-purple-500/30 rounded-full text-[10px] font-bold">
                        {item.category}
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-3.5 rounded-2xl border border-slate-800 flex justify-between items-center font-mono">
                    <div>
                      <span className="text-emerald-400 font-black text-base block">
                        {item.priceDalla.toLocaleString()} Ɗ
                      </span>
                      {item.priceBBZD !== undefined && (
                        <span className="text-slate-400 text-[10px]">BZ$ {item.priceBBZD.toLocaleString()}</span>
                      )}
                    </div>
                    {item.seller === selectedAccount.address ? (
                      <span className="px-4 py-2.5 bg-slate-800 text-slate-400 font-bold rounded-xl text-xs border border-slate-700/50">
                        Your listing
                      </span>
                    ) : (
                      <button
                        onClick={() => { void handleBuyMarketDomain(item); }}
                        className="px-4 py-2.5 bg-gradient-to-r from-purple-500 to-indigo-600 hover:from-purple-400 hover:to-indigo-500 text-white font-bold rounded-xl text-xs transition-all shadow-md shadow-purple-500/20"
                      >
                        Buy Now
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* List Domain Modal */}
      {showListModal && domainToList && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-[#030914] border border-purple-500/30 rounded-3xl p-6 sm:p-8 max-w-md w-full space-y-5 shadow-2xl text-xs">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Storefront size={20} className="text-purple-400" />
                List {domainToList.name}{domainToList.tld}
              </h3>
              <button
                onClick={() => setShowListModal(false)}
                className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleListDomainForSale} className="space-y-4">
              <div>
                <label className="text-slate-400 uppercase font-bold text-[10px] block mb-1">
                  Asking Price in DALLA (Ɗ)
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  step="any"
                  placeholder="e.g. 500"
                  value={listPriceDalla}
                  onChange={(e) => setListPriceDalla(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-sm text-white font-mono focus:border-purple-400 focus:outline-none"
                />
                {listPriceDalla && !isNaN(parseFloat(listPriceDalla)) && (
                  <p className="text-slate-400 text-[10px] mt-1 font-mono">
                    Reaches the chain as {Math.floor(parseFloat(listPriceDalla) * 1e12).toLocaleString()} planck
                  </p>
                )}
              </div>

              <div className="bg-slate-900 p-3.5 rounded-xl border border-slate-800 text-[11px] text-slate-300 space-y-1">
                <p>• Your domain stays in your name while listed — ownership moves only when a buyer purchases it.</p>
                <p>• A 5% marketplace fee is deducted from the sale price when it sells.</p>
                <p>• The listing expires after 30 days (432,000 blocks) if unsold.</p>
              </div>

              <button
                type="submit"
                className="w-full py-3.5 bg-gradient-to-r from-purple-500 to-indigo-600 hover:from-purple-400 hover:to-indigo-500 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all shadow-lg shadow-purple-500/25"
              >
                Publish to P2P Marketplace
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
