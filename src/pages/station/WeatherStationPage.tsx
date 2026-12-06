import { Button, Card, Flex, Image, Text } from '@chakra-ui/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OrbitProgress } from 'react-loading-indicators';
import CardIndividual from '../../components/elements/CardIndividual';
import Introduction from '../../components/elements/Introduction';
import { fetchStationData, parseWeatherStationToXYFormat, StationResponseFormat } from '../../components/requests/stationBackend';
import { layoutConfig, useColor } from '../../components/style';
// MapView vermeidet Namenskonflikt mit dem Map-Cache.
import MapView from './Map';
import { convertToPlotlyChartFormat, PlotlyChartDataFormat } from '../../components/plotly/PlotlyChartFormat';
import PlotlyChart from '../../components/plotly/DefaultChart';
import CurrentWeather from './currentWeather';

type StationRangeCacheEntry = {
    stationData: StationResponseFormat[];
};

type StationPreset = 'day' | 'week' | 'month' | 'year' | 'all';
const STATION_CHART_MAX_BINS = 1000;
const STATION_PRESETS: StationPreset[] = ['day', 'week', 'month', 'year', 'all'];

export default function WeatherStationPage() {
    const { t } = useTranslation();
    const [weather, setWeather] = useState<PlotlyChartDataFormat[] | null>(null)
    // Zeitraumwahl
    const [selectedRange, setSelectedRange] = useState<StationPreset | 'custom'>('week')
    const [chartRevision, setChartRevision] = useState(0)
    const [isRangeLoading, setIsRangeLoading] = useState(false)
    const [visibleRange, setVisibleRange] = useState<[string, string] | undefined>()
    const [ceilometerImageUrl, setCeilometerImageUrl] = useState(`https://www.dwd.de/DWD/forschung/luftchemie/chm15k_konstanz.png?ts=${Date.now()}`)
    const demoMode = new URLSearchParams(window.location.search).has('stationDemo')
    // Geladene Zeiträume im Seitenspeicher behalten.
    const stationDataCache = useRef<Map<string, StationRangeCacheEntry>>(new Map())
    const pendingStationRequests = useRef<Map<string, Promise<StationResponseFormat[] | null>>>(new Map())
    const activeRangeKey = useRef('week')
    const displayedStationData = useRef<StationResponseFormat[]>([])
    const presetBounds = useRef<Partial<Record<StationPreset, [Date, Date]>>>({})
    const loadingColor = useColor('primary')
    const chartLayout = useMemo(() => {
        const dataRange = weather ? getDataRange(weather) : undefined
        const range = visibleRange ?? dataRange
        const showHours = !!range && Date.parse(range[1]) - Date.parse(range[0]) < 48 * 60 * 60 * 1000

        return {
            xaxis: {
                title: { text: '' },
                tickformat: showHours ? '%d.%m.%Y %Hh' : '%d.%m.%Y',
                range,
                rangeslider: {
                    visible: true,
                    thickness: 0.08,
                    // Anchor the overview to the full retained data range.
                    range: dataRange,
                },
            },
            // Keep manual zoom; preset clicks explicitly advance this revision.
            uirevision: `station-chart-${chartRevision}`,
            annotations: [
                {
                    text: t('data.time'),
                    x: 0.5,
                    xref: 'paper',
                    y: -0.23,
                    yref: 'paper',
                    showarrow: false,
                    xanchor: 'center',
                    yanchor: 'top',
                },
            ],
            margin: { l: 50, r: 40, t: 0, b: 110 },
            legend: {
                orientation: 'h',
                x: 0.5,
                y: -0.34,
                xanchor: 'center',
                yanchor: 'top',
                traceorder: 'normal',
            },
        }
    }, [chartRevision, t, visibleRange, weather])

    useEffect(() => {
        const stop = new Date()
        for (const range of STATION_PRESETS) {
            const start = new Date(stop)
            if (range === 'day') start.setTime(stop.getTime() - 24 * 60 * 60 * 1000)
            if (range === 'week') start.setTime(stop.getTime() - 7 * 24 * 60 * 60 * 1000)
            if (range === 'month') start.setTime(stop.getTime() - 30 * 24 * 60 * 60 * 1000)
            if (range === 'year') start.setFullYear(start.getFullYear() - 1)
            if (range === 'all') start.setTime(new Date('2025-07-23T14:00:00Z').getTime())
            presetBounds.current[range] = [start, stop]
        }

        // Start week and month together; preload longer ranges only after bin support is confirmed.
        const [monthStart, monthStop] = presetBounds.current.month!
        void fetchStationRange('month', monthStart, monthStop, false)

        const [weekStart, weekStop] = presetBounds.current.week!
        void fetchStationRange('week', weekStart, weekStop, true).then(weekData => {
            if (weekData === null || weekData.length > STATION_CHART_MAX_BINS) return
            const preloadOrder: StationPreset[] = ['day', 'year', 'all']
            for (const range of preloadOrder) {
                const [start, end] = presetBounds.current[range]!
                void fetchStationRange(range, start, end, false)
            }
        })
    }, [])

    useEffect(() => {
        const updateImage = () => setCeilometerImageUrl(
            `https://www.dwd.de/DWD/forschung/luftchemie/chm15k_konstanz.png?ts=${Date.now()}`
        )
        updateImage()
        const intervalId = setInterval(updateImage, 60 * 60 * 1000)
        return () => clearInterval(intervalId)
    }, [])

    function selectPresetRange(range: StationPreset) {
        setSelectedRange(range)
        const [start, stop] = presetBounds.current[range] ?? [new Date(), new Date()]
        updateVisibleRange(start, stop)
        setChartRevision(revision => revision + 1)
        void fetchStationRange(range, start, stop, true)
    }

    function updateVisibleRange(start: Date, stop: Date) {
        const nextRange: [string, string] = [start.toISOString(), stop.toISOString()]
        // Avoid a second plot update when the response confirms the active range.
        setVisibleRange(current => current?.[0] === nextRange[0] && current?.[1] === nextRange[1] ? current : nextRange)
    }

    async function fetchStationRange(cacheKey: string, start: Date, stop: Date, activate: boolean) {
        if (activate) {
            activeRangeKey.current = cacheKey
            setIsRangeLoading(true)
            if (cacheKey.startsWith('custom:')) {
                updateVisibleRange(start, stop)
            }
        }
        const cached = stationDataCache.current.get(cacheKey)
        if (cached) {
            if (activate) applyStationData(cacheKey, cached.stationData, start, stop)
            return cached.stationData
        }

        if (demoMode) {
            const stationData = createDemoStationData(start, stop, STATION_CHART_MAX_BINS)
            stationDataCache.current.set(cacheKey, { stationData })
            if (activate) applyStationData(cacheKey, stationData, start, stop)
            return stationData
        }

        let request = pendingStationRequests.current.get(cacheKey)
        if (!request) {
            request = fetchStationData(start, stop, STATION_CHART_MAX_BINS)
            pendingStationRequests.current.set(cacheKey, request)
        }
        const stationData = await request
        pendingStationRequests.current.delete(cacheKey)
        if (stationData !== null) stationDataCache.current.set(cacheKey, { stationData })
        if (activate && activeRangeKey.current === cacheKey && stationData !== null) {
            applyStationData(cacheKey, stationData, start, stop)
        } else if (activate && activeRangeKey.current === cacheKey) {
            setIsRangeLoading(false)
        }
        return stationData
    }

    function applyStationData(cacheKey: string, stationData: StationResponseFormat[], start: Date, stop: Date) {
        const measured = stationData.filter(entry => !isFallback(entry))
        const dataToShow = cacheKey.startsWith('custom:')
            ? mergeStationData(displayedStationData.current, measured, start, stop)
            : measured
        displayedStationData.current = dataToShow
        buildStationChart(dataToShow)
        updateVisibleRange(start, stop)
        setIsRangeLoading(false)
    }

    function mergeStationData(
        existing: StationResponseFormat[],
        incoming: StationResponseFormat[],
        start: Date,
        stop: Date,
    ): StationResponseFormat[] {
        // Replace points inside the zoom with finer data; keep the surrounding history.
        const startMs = start.getTime()
        const stopMs = stop.getTime()
        const merged = new Map<number, StationResponseFormat>()
        for (const point of existing) {
            const timestamp = Date.parse(point.time)
            if (timestamp < startMs || timestamp > stopMs) merged.set(timestamp, point)
        }
        for (const point of incoming) {
            const timestamp = Date.parse(point.time)
            if (Number.isFinite(timestamp)) merged.set(timestamp, point)
        }

        // Sort numeric timestamps once; new points replace older duplicates.
        return [...merged.entries()]
            .sort(([left], [right]) => left - right)
            .map(([, point]) => point)
    }

    function handleStationChartRange([startText, stopText]: [string, string]) {
        const start = new Date(startText)
        const stop = new Date(stopText)
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(stop.getTime()) || start >= stop) return

        // Treat a manual zoom as its own range so preset buttons remain usable.
        setSelectedRange('custom')
        const cacheKey = `custom:${start.toISOString()}:${stop.toISOString()}`
        void fetchStationRange(cacheKey, start, stop, true)
    }

    function buildStationChart(displayedMeasured: StationResponseFormat[]) {
        if (displayedMeasured.length === 0) { setWeather([]); return }

        // Convert timestamps once and reuse them across all three sensor lines.
        const sharedX = convertToPlotlyChartFormat(
            parseWeatherStationToXYFormat(displayedMeasured, 'temperature'),
            'line',
        ).x
        const traces: PlotlyChartDataFormat[] = [
            createTrace(displayedMeasured, sharedX, 'temperature', t('data.temperature'), 'y1', '#e67e22'),
            createTrace(displayedMeasured, sharedX, 'water_temperature', t('data.waterTemp'), 'y1', '#3498db'),
            createTrace(displayedMeasured, sharedX, 'humidity', t('data.humidity'), 'y2', '#27ae60'),
        ].filter(trace => trace.x.length > 0)

        setWeather(traces)
    }

    function isFallback(entry: StationResponseFormat): boolean {
        return entry.is_fallback === true || entry.is_fallback === 'true'
    }

    function createDemoStationData(start: Date, stop: Date, maxBins: number): StationResponseFormat[] {
        const startMs = start.getTime()
        const durationMs = Math.max(1, stop.getTime() - startMs)
        const count = Math.min(maxBins, Math.ceil(durationMs / 10_000) + 1)
        const binWidthMs = durationMs / count
        return Array.from({ length: count }, (_, index) => {
            const binStartMs = startMs + index * binWidthMs
            const timestamp = new Date(binStartMs + binWidthMs / 2)
            const samples = Array.from({ length: 5 }, (_, sampleIndex) => {
                const hours = (binStartMs + binWidthMs * (sampleIndex + 0.5) / 5 - startMs) / 3_600_000
                const dailyWave = Math.sin(hours / 24 * Math.PI * 2)
                const seasonal = Math.sin(hours / (24 * 30) * Math.PI * 2) * 5
                return {
                    temperature: 12 + seasonal + dailyWave * 2,
                    humidity: Math.max(25, Math.min(95, 72 - seasonal * 1.5 - dailyWave * 8)),
                    water_temperature: 13.5 + seasonal * 0.35 + dailyWave * 0.4,
                }
            })
            return {
                time: timestamp.toISOString(),
                temperature: samples.reduce((sum, value) => sum + value.temperature, 0) / samples.length,
                humidity: samples.reduce((sum, value) => sum + value.humidity, 0) / samples.length,
                water_temperature: samples.reduce((sum, value) => sum + value.water_temperature, 0) / samples.length,
            }
        })
    }

    function createTrace(
        data: StationResponseFormat[],
        sharedX: string[],
        value: 'temperature' | 'water_temperature' | 'humidity',
        name: string,
        yAxis: 'y1' | 'y2',
        color: string,
    ): PlotlyChartDataFormat {
        return {
            x: sharedX,
            y: data.map(entry => entry[value]),
            name: `${name} (${t('weatherStation.measured')})`,
            type: 'scatter',
            mode: 'lines',
            yaxis: yAxis,
            line: { color, shape: 'linear' },
        }
    }


    return (
        <Flex direction='column' width='calc(100% - 20px)' minW="0" gap={layoutConfig.gap} margin={layoutConfig.margin} overflow="auto" maxHeight={'calc(100dvh - 20px)'}>

            <Introduction
                header={t('weatherStation.title')}
                text={t('weatherStation.description')}
            />

            {!demoMode && <CurrentWeather></CurrentWeather>}

            <Flex gap={layoutConfig.gap} flexDirection="column">
                {demoMode && <Text color="orange.300" textAlign="center">Demo-Daten – künstliche Werte, keine Live-Messungen</Text>}
                {/* Zeitraum-Schaltflächen und Diagrammstatus */}
                <Flex gap={2} justifyContent="center" flexWrap="wrap">
                    {(['day', 'week', 'month', 'year', 'all'] as const).map((range) => (
                        <Button key={range} size="sm" variant={selectedRange === range ? 'solid' : 'outline'} onClick={() => selectPresetRange(range)}>
                            {t(`weatherStation.range${range[0].toUpperCase()}${range.slice(1)}`)}
                        </Button>
                    ))}
                </Flex>
                {isRangeLoading && weather !== null && (
                    <Text textAlign="center" fontSize="sm" aria-live="polite">
                        {t('weatherStation.loadingData')}
                    </Text>
                )}
                {weather === null ? (
                    <Flex width="100%" justifyContent="center" alignItems="center" minH="180px">
                        <OrbitProgress color={loadingColor} size="medium" />
                    </Flex>
                ) : weather.length === 0 ? (
                    <Text textAlign="center">{t('weatherStation.noDataAvailable')}</Text>
                ) : (
                    <PlotlyChart
                        data={weather}
                        onRangeSelected={handleStationChartRange}
                        title={t('weatherStation.graph')}
                        yAxis={t('data.temperature')}
                        xAxis={t('data.time')}
                        y2Axis={t('data.humidity')}
                        dateFormat='day'
                        customLayout={chartLayout} />
                )}
            </Flex>

            <Flex gap={layoutConfig.gap} flexDirection={{ lg: "row", base: 'column' }}>
                <Image
                    src="/assets/weatherstation/Steg.jpeg"
                    alt="Weather station at the HTWG pier"
                    width="100%"
                    maxW={{ lg: "40%", base: "100%" }}
                    objectFit="cover"
                    borderRadius="md"
                />
                <MapView></MapView>
            </Flex>

            <Flex gap={layoutConfig.gap}>
                <CardIndividual header={t('weatherStation.technicalDetailsHeader')} body={t('weatherStation.technicalDetailsText')}></CardIndividual>
            </Flex>

            <Card
                bg={useColor('background')}
                color={useColor('text')}
                padding={layoutConfig.padding}
                borderRadius={layoutConfig.borderRadius}
                width="100%"
            >
                <Flex direction="column" align="center" gap={layoutConfig.smallGap}>
                    <Text fontWeight="bold" textAlign="center" fontSize="18px">
                        {t('data.ceilometer')}
                    </Text>
                    <Image
                        src={ceilometerImageUrl}
                        alt="DWD Ceilometer Konstanz"
                        width="90%"
                        maxH="600px"
                        objectFit="contain"
                        fallback={<OrbitProgress color={loadingColor} size="medium" />}
                    />
                </Flex>
            </Card>

            <Card
                bg={useColor('background')}
                color={useColor('text')}
                padding={layoutConfig.padding}
                borderRadius={layoutConfig.borderRadius}
                width="100%"
            >
                <Flex direction="column" align="center" gap={layoutConfig.smallGap}>
                    <Text fontWeight="bold" textAlign="center" fontSize="18px">
                        {t('data.uvSensor')}
                    </Text>
                    <Text textAlign="center">
                        {t('data.comingSoon')}
                    </Text>
                </Flex>
            </Card>

        </Flex>
    )
}

function getDataRange(data: PlotlyChartDataFormat[]): [string, string] | undefined {
    // All station traces share x values, so inspect only the first one.
    const timestamps = data[0]?.x ?? []
    let earliest = Number.POSITIVE_INFINITY
    let latest = Number.NEGATIVE_INFINITY
    for (const value of timestamps) {
        const timestamp = Date.parse(value)
        if (!Number.isFinite(timestamp)) continue
        earliest = Math.min(earliest, timestamp)
        latest = Math.max(latest, timestamp)
    }
    if (!Number.isFinite(earliest) || !Number.isFinite(latest)) return undefined
    return [
        new Date(earliest).toISOString(),
        new Date(latest).toISOString(),
    ]
}
