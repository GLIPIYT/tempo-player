import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Each snapshot includes the entire session. Summing all lines would
// multiply the results by the number of refreshes and queue updates.
const args = process.argv.slice(2)
const all = args.includes('--all')
const paths = args.filter(arg => arg !== '--all')
const root = process.env.LOCALAPPDATA
if (!paths.length && root && existsSync(root)) {
  for (const profile of readdirSync(root).filter(name => /^com\.tempo\.player(?:\.clean[a-z0-9]+)?$/i.test(name))) {
    paths.push(join(root, profile, 'logs', 'flow-metrics.jsonl'))
  }
}

function sessions(path) {
  const latest = new Map()
  const files = [path]
  if (path.endsWith('flow-metrics.jsonl')) files.unshift(path.replace(/\.jsonl$/, '.previous.jsonl'))
  for (const file of files) {
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!line) continue
      let row
      try { row = JSON.parse(line) } catch { continue } // An append may still be in progress.
      if (!row?.session || !Number.isSafeInteger(row.seq) || !Number.isSafeInteger(row.writtenAtUnixMs)) continue
      if ((latest.get(row.session)?.seq ?? 0) < row.seq) latest.set(row.session, row)
    }
  }
  return [...latest.values()].sort((a, b) => b.writtenAtUnixMs - a.writtenAtUnixMs)
}

let printed = false
for (const path of paths) {
  const snapshots = sessions(path)
  if (!snapshots.length) continue
  const rows = all ? snapshots : snapshots.slice(0, 1)
  const sum = key => rows.reduce((total, row) => total + (Number.isSafeInteger(row[key]) ? row[key] : 0), 0)
  const checked = sum('mbCheckedTracks')
  const found = sum('mbFoundTracks')
  const resolved = sum('mbMatches') + sum('mbMisses')
  const hitRate = resolved ? `${(100 * sum('mbMatches') / resolved).toFixed(1)}% совпадений среди проверок с ответом` : 'пока нет проверок с ответом'
  const when = new Date(rows[0].writtenAtUnixMs).toLocaleString('ru-RU')
  console.log('\n' + path)
  console.log(all ? `Сумма за сеансы (${rows.length}). Повторные треки учитываются раз в каждом сеансе.` : `Последний сеанс · ${when}`)
  console.log(`SoundCloud в потоке · в очереди ${sum('scQueued')}, играли ${sum('scPlayed')}`)
  console.log(checked ? `MusicBrainz · уникальных треков в поиске ${checked}, найдено ${found}, с тегами ${sum('mbTaggedTracks')}, уточнён исполнитель у ${sum('mbRecoveredArtists')}` : 'MusicBrainz · запросов пока не было')
  console.log(`Проверки · ${hitRate}, всего ${sum('mbChecks')}, совпадений ${sum('mbMatches')}, без совпадений ${sum('mbMisses')}, ошибок ${sum('mbErrors')}, отменено ${sum('mbCancelled')}`)
  console.log(`Запросы · всего ${sum('mbRequests')}, ограничений ${sum('mbThrottled')}, сетевых ошибок ${sum('mbNetworkErrors')}, HTTP-ошибок ${sum('mbHttpErrors')}, прочих ошибок ${sum('mbOtherErrors')}`)
  console.log(`Ошибок при запросе подробностей · ${sum('mbDetailErrors')}`)
  console.log(`Оценка изменилась благодаря MusicBrainz · всего ${sum('mbRankedTracks')}, в очереди ${sum('mbRankedQueued')}, играли ${sum('mbRankedPlayed')}`)
  console.log(`Поиск оригиналов в SoundCloud · запросов ${sum('scSearches')}, ошибок ${sum('scSearchErrors')}`)
  console.log(`Перезаливы · найдено оригиналов ${sum('originalsFound')}, заменено в очереди ${sum('originalsReplaced')}, заиграли ${sum('originalsPlayed')}, только ссылка при воспроизведении ${sum('originalsLinkOnly')}`)
  console.log(`Из них с помощью MusicBrainz · найдено ${sum('mbAssistedFound')}, заменено ${sum('mbAssistedReplaced')}`)
  if (rows.some(row => 'soundScored' in row)) {
    console.log(`Завершённые прослушивания в потоке · положительных ${sum('listensPositive')}, пропусков с влиянием на вкус ${sum('skipsLearning')}, нейтральных ${sum('listensNeutral')}`)
    console.log(`Краткая память · среди заигравших треков получили прибавку ${sum('sessionPositivePlayed')}, штраф ${sum('sessionNegativePlayed')}, бонус за связи ${sum('connectionsPlayed')}`)
    console.log(`Звучание · оценка по аудио изменилась у ${sum('soundScored')}, из них играли ${sum('soundPlayed')}. По звучанию исходного трека в подборе · ${sum('soundSeedPlayed')}`)
    console.log(`Открытия · в очереди ${sum('discoveryQueued')}, играли ${sum('discoveryPlayed')}`)
    if (rows.some(row => 'reservePlayed' in row)) {
      console.log(`Запас знакомых исполнителей · в очереди ${sum('reserveQueued')}, играли ${sum('reservePlayed')}`)
    }
    if ('pairedLikes' in rows[0]) {
      console.log(`Лайки с уменьшенным весом сейчас · скип сразу после лайка ${rows[0].pairedLikes}, скип при повторном включении ${rows[0].laterSkippedLikes}`)
    }
    if (rows.some(row => 'languageFiltered' in row)) {
      console.log(`Языковой фильтр · отсеяно кандидатов при подборе ${sum('languageFiltered')}, возвратов к выбору без фильтра ${sum('languageFallbacks')}`)
      console.log(`Индекс звучания · найдено в индексе ${sum('indexHits')}, добавлено ${sum('indexAdded')}, анализ недоступен ${sum('indexMissing')}`)
    }
    if (rows.some(row => 'discoveryInterval' in row)) {
      console.log(`Новые исполнители · пропусков ${sum('discoverySkips')}, дизлайков ${sum('discoveryDislikes')}, положительных прослушиваний ${sum('discoveryPositive')}`)
      const interval = rows[0].discoveryInterval
      if (interval) console.log(`Последний целевой интервал · ${interval} рекомендаций. С приоритетом знакомых исполнителей играло треков · ${sum('familiarPriorityPlayed')}`)
      console.log(`Треков SoundCloud без данных о выборе в текущем сеансе · ${sum('untrackedPicksPlayed')}`)
    }
    console.log(`Повторы · исключено копий ${sum('duplicatesExcluded')}, отложено возможных перезаливов ${sum('repostDeferred')}`)
  }
  if (rows.some(row => 'transitionPlayed' in row)) {
    console.log(`Переходы · играло после подбора по настроению ${sum('transitionPlayed')}, из них с аудиоанализом ${sum('transitionAudioPlayed')}. Подбор изменил выбор трека ${sum('transitionChanged')} раз`)
  }
  if (rows.some(row => 'filteredSpeech' in row)) {
    console.log(`Отсев по записям · речь ${sum('filteredSpeech')}, детские ${sum('filteredKids')}, длинные и сборники ${sum('filteredLong')}, короткие ${sum('filteredShort')}, слабое совпадение ${sum('filteredWeak')}`)
    console.log(`Сходство · снижен вес исходной песни для ${sum('sourceLimited')} записей, уменьшен бонус памяти для ${sum('memoryLimited')}`)
    console.log(`Возврат к знакомым · серий ${sum('recoveryStarted')}, ослаблений после прослушивания ${sum('recoveryEased')}. С приоритетом в очереди ${sum('recoveryQueued')}, запущено ${sum('recoveryPlayed')}, успешных ${sum('recoveryPositive')}, пропусков ${sum('recoverySkipped')}`)
    console.log(`Пропуски · обложки ${sum('skipCover')}, кнопки потока ${sum('skipHome')}, очередь ${sum('skipQueue')}, плеер ${sum('skipPlayer')}, клавиатура ${sum('skipShortcut')}, другие ${sum('skipOther')}`)
    console.log(`Перестановки · успели уйти дальше ${sum('adaptMovedOn')}. Первых запусков из очереди ${sum('adaptAuto')}, успешных ${sum('adaptAutoPositive')}, пропусков ${sum('adaptAutoSkipped')}`)
  }
  if (rows.some(row => 'adaptPairs' in row)) {
    console.log(`Колесо · быстрых переходов со слабым весом ${sum('wheelSkims')}, без оценки ${sum('wheelNeutral')}. Обычные пропуски · из очереди ${sum('queueSkips')}, остальные ${sum('manualSkips')}`)
    console.log(`Адаптация · пар пропусков ${sum('adaptPairs')}, оставили порядок ${sum('adaptKept')}, предложено перестановок ${sum('adaptProposed')}, подтверждено ${sum('adaptApplied')}`)
    console.log(`Поднятые в очереди · запущено позиций ${sum('adaptPlayed')}, успешных прослушиваний ${sum('adaptPositive')}, пропусков ${sum('adaptSkipped')}`)
    console.log(`Память источников · сыграло с бонусом ${sum('memoryBoosted')}, со штрафом ${sum('memoryReduced')}. Поменялся выбор в ${sum('memoryChangedQueued')} позициях, запущено ${sum('memoryChangedPlayed')}, успешных прослушиваний ${sum('memoryPositive')}, пропусков ${sum('memorySkipped')}`)
  }
  printed = true
}
if (!printed) console.log('Лог потока пока пуст. Можно указать файл командой npm run flow:stats -- "путь к flow-metrics.jsonl".')
