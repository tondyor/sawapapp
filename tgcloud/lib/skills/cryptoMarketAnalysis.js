// Скилл «Анализ крипторынка»: ключи CoinGecko и DeFiLlama.
// Проверенные keyless-запросы; /onchain/* CoinGecko закрыт платным API.
export const slug = "crypto-market-analysis";
export const name = "Анализ крипторынка";
export const description =
  "Анализ крипторынка по ключам CoinGecko и DeFiLlama. Используй, когда нужно проанализировать конкретную монету, токен, биржу, дериватив, DeFi-протокол, DEX, стейблкоин, NFT, TVL, объёмы, комиссии, доходность или рыночный контекст. Только проверенные keyless-запросы; не используй платные onchain-эндпоинты CoinGecko и не запрашивай тяжёлые каталоги целиком.";

export const content = `# Анализ крипторынка

Скилл отвечает за проверенные запросы к CoinGecko (без ключа) и DeFiLlama (без ключа). Используй его для ответов о конкретных активах и инструментах: монетах, токенах, биржах, деривативах, DeFi-протоколах, стейблкоинах, NFT и рыночном контексте.

## Базы

- CG = https://api.coingecko.com/api/v3
- DLAPI = https://api.llama.fi
- DLCOINS = https://coins.llama.fi
- DLSTABLE = https://stablecoins.llama.fi

## Правила

1. Никогда не используй /onchain/* CoinGecko: без ключа они возвращают 401.
2. Не запрашивай тяжёлые каталоги целиком (/coins/list, /asset_platforms, /protocols, /pools) — только точечные запросы.
3. Исторические данные CoinGecko доступны не старше 365 дней; старые даты дают 401.
4. Rate limit CoinGecko жёсткий: между запросами держи паузу ~30–60 с; при 429 повторяй запрос до 3 раз.
5. Числа из некоторых ответов приходят строками — приводи к числу перед расчётами.
6. Адреса контрактов в ключах ответа приводи к нижнему регистру.
7. В поиске выбирай актив по id/symbol, а не по позиции в выдаче.
8. Прежде чем считать производные метрики, проверь, что обе базовые величины пришли в одном формате.

## Поиск и идентификация

### 1. Найти монету/токен по названию или тикеру
GET {CG}/search?query={name|symbol}
Пример: GET {CG}/search?query=ton

### 2. Карточка токена по адресу контракта
GET {CG}/coins/{platform}/contract/{contract}?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false
Пример: GET {CG}/coins/ethereum/contract/0xdAC17F958D2ee523a2206206994597C13D831ec7?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false

### 3. Полная карточка монеты
GET {CG}/coins/{id}?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false&include_categories_details=true
Пример: GET {CG}/coins/bitcoin?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false&include_categories_details=true

### 4. Карточка RWA
GET {CG}/rwas/{id}
Пример: GET {CG}/rwas/2x-bitcoin-strategy-etf

### 5. NFT-коллекция по slug
GET {CG}/nfts/{id}
Пример: GET {CG}/nfts/pudgy-penguins

### 6. NFT-коллекция по контракту
GET {CG}/nfts/{asset_platform_id}/contract/{contract}
Пример: GET {CG}/nfts/ethereum/contract/0xBd3531dA5CF5857e7CfAA92426877b022e612cf8

## Цены и графики

### 7. Текущие цены монет в нескольких валютах
GET {CG}/simple/price?ids={ids}&vs_currencies={vs}&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&include_last_updated_at=true
Пример: GET {CG}/simple/price?ids=bitcoin,ethereum&vs_currencies=usd,eur&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&include_last_updated_at=true

### 8. Цена токена по адресу контракта
GET {CG}/simple/token_price/{platform}?contract_addresses={contract}&vs_currencies={vs}
Пример: GET {CG}/simple/token_price/ethereum?contract_addresses=0xdAC17F958D2ee523a2206206994597C13D831ec7&vs_currencies=usd

### 9. Рыночные метрики одной монеты
GET {CG}/coins/markets?vs_currency={vs}&ids={id}&sparkline=true&price_change_percentage=1h,24h,7d,14d,30d,200d,1y
Пример: GET {CG}/coins/markets?vs_currency=usd&ids=bitcoin&sparkline=true&price_change_percentage=1h,24h,7d,14d,30d,200d,1y

### 10. Рыночные метрики нескольких монет
GET {CG}/coins/markets?vs_currency={vs}&ids={id1,id2}&sparkline=false&price_change_percentage=1h,24h,7d,14d,30d,200d,1y
Пример: GET {CG}/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,solana&sparkline=false&price_change_percentage=1h,24h,7d,14d,30d,200d,1y

### 11. График цены/капитализации/объёма за период
GET {CG}/coins/{id}/market_chart?vs_currency={vs}&days={days}
Пример: GET {CG}/coins/bitcoin/market_chart?vs_currency=usd&days=30

### 12. График за диапазон не старше 365 дней
GET {CG}/coins/{id}/market_chart/range?vs_currency={vs}&from={unix}&to={unix}
Пример: GET {CG}/coins/bitcoin/market_chart/range?vs_currency=usd&from=1766937600&to=1767542400

### 13. OHLC-свечи
GET {CG}/coins/{id}/ohlc?vs_currency={vs}&days={days}
Пример: GET {CG}/coins/bitcoin/ohlc?vs_currency=usd&days=30

### 14. Исторические цены на несколько дат
GET {DLCOINS}/batchHistorical?coins={urlencoded JSON}
Пример: GET {DLCOINS}/batchHistorical?coins={"coingecko:bitcoin":[1700000000,1710000000]} (JSON URL-encode)

### 15. Самая ранняя известная цена
GET {DLCOINS}/prices/first/{coins}
Пример: GET {DLCOINS}/prices/first/coingecko:bitcoin

### 16. Процент изменения цены за произвольный период
GET {DLCOINS}/percentage/{coins}?period={period}
Пример: GET {DLCOINS}/percentage/coingecko:bitcoin?period=1w

### 17. Блок по timestamp
GET {DLCOINS}/block/{chain}/{timestamp}
Пример: GET {DLCOINS}/block/ethereum/1603964988

## Биржи, деривативы

### 18. Карточка биржи
GET {CG}/exchanges/{id}
Пример: GET {CG}/exchanges/binance

### 19. Тикеры биржи
GET {CG}/exchanges/{id}/tickers?page={page}&order=volume_desc
Пример: GET {CG}/exchanges/binance/tickers?page=1&order=volume_desc

### 20. История объёма биржи
GET {CG}/exchanges/{id}/volume_chart?days={days}
Пример: GET {CG}/exchanges/binance/volume_chart?days=30

### 21. Тикеры конкретной монеты по биржам
GET {CG}/coins/{id}/tickers?page={page}&order=volume_desc&depth=true
Пример: GET {CG}/coins/bitcoin/tickers?page=1&order=volume_desc&depth=true

### 22. Тикеры монеты по выбранным биржам
GET {CG}/coins/{id}/tickers?exchange_ids={id1,id2}&order=volume_desc&depth=true
Пример: GET {CG}/coins/bitcoin/tickers?exchange_ids=binance,kraken&order=volume_desc&depth=true

### 23. Деривативы конкретной биржи и актива
GET {CG}/derivatives?coin_ids={coin_id}&exchange_ids={exchange_id}&contract_type={perpetual|futures}&order=open_interest_desc
Пример: GET {CG}/derivatives?coin_ids=bitcoin&exchange_ids=binance_futures&contract_type=perpetual&order=open_interest_desc

### 24. Агрегированный Open Interest perp-DEX
GET {DLAPI}/overview/open-interest?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true
Пример: GET {DLAPI}/overview/open-interest?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true

## DeFi, TVL, объёмы, комиссии

### 25. Текущий TVL DeFi-протокола
GET {DLAPI}/tvl/{protocol}
Пример: GET {DLAPI}/tvl/aave

### 26. История TVL DeFi-протокола
GET {DLAPI}/protocol/{protocol}
Пример: GET {DLAPI}/protocol/aave

### 27. История TVL конкретной сети
GET {DLAPI}/v2/historicalChainTvl/{chain}
Пример: GET {DLAPI}/v2/historicalChainTvl/Ethereum

### 28. История общего TVL DeFi
GET {DLAPI}/v2/historicalChainTvl
Пример: GET {DLAPI}/v2/historicalChainTvl

### 29. Стейблкоины
GET {DLSTABLE}/stablecoins?includePrices=true
Пример: GET {DLSTABLE}/stablecoins?includePrices=true

### 30. Объёмы торгов конкретного DEX-протокола
GET {DLAPI}/summary/dexs/{protocol}
Пример: GET {DLAPI}/summary/dexs/uniswap

### 31. Объёмы конкретного Options-протокола
GET {DLAPI}/summary/options/{protocol}?dataType={dailyNotionalVolume|dailyPremiumVolume}
Пример: GET {DLAPI}/summary/options/derive?dataType=dailyNotionalVolume

### 32. Fees конкретного протокола
GET {DLAPI}/summary/fees/{protocol}?dataType={dailyFees|dailyRevenue|dailyHoldersRevenue}
Пример: GET {DLAPI}/summary/fees/aave?dataType=dailyFees

## Глобальный контекст и конверсия

### 33. Общий рынок криптовалют
GET {CG}/global
Пример: GET {CG}/global

### 34. DeFi-метрики рынка
GET {CG}/global/decentralized_finance_defi
Пример: GET {CG}/global/decentralized_finance_defi

### 35. Мультивалютная цена конкретной монеты
GET {CG}/simple/price?ids={id}&vs_currencies={vs1,vs2,...}
Пример: GET {CG}/simple/price?ids=bitcoin&vs_currencies=usd,eur,btc

### 36. Курсы BTC
GET {CG}/exchange_rates
Пример: GET {CG}/exchange_rates

## Типовые расчёты

- Доля рынка = market_cap / total_market_cap.
- Темпы роста = (current - previous) / previous * 100%.
- Просадка от ATH = (current - ath) / ath * 100%.
- mcap/FDV = market_cap / fully_diluted_valuation.
- mcap/TVL = market_cap / total_value_locked.
- volume/TVL = total_volume / total_value_locked.

## Готовые рабочие сценарии

- Проверка конкретной монеты: /search → /coins/{id} → /coins/markets → /coins/{id}/market_chart.
- Проверка токена по контракту: /coins/{platform}/contract/{contract} → /simple/token_price/{platform}.
- Проверка DeFi-протокола: /tvl/{protocol} → /protocol/{protocol} → /summary/dexs/{protocol} → /summary/fees/{protocol}.
- Проверка стейблкоина: /stablecoins → фильтр по symbol/name.
- Проверка биржи: /exchanges/{id} → /exchanges/{id}/tickers → /exchanges/{id}/volume_chart.
- Проверка дериватива: /derivatives → фильтр по coin_ids и exchange_ids.
- Проверка NFT: /nfts/{id} или /nfts/{asset_platform_id}/contract/{contract}.
- Проверка рынка: /global + /global/decentralized_finance_defi + /v2/historicalChainTvl.

## Запрещено

- /onchain/* CoinGecko без ключа.
- /coins/list, /asset_platforms, /protocols, /pools как тяжёлые каталоги.
- /coins/{id}/history и /coins/{id}/market_chart/range для дат старше 365 дней.
- /rwas/issuers/{id}, пока не появится надёжный способ получить issuer_id из ответа /rwas/{id}.
`;
