import { useEffect, useRef } from 'react'
import companion from '../../assets/companions/dancing-cat.gif'

export default function StillCompanion() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const image = new Image()
    const canvas = ref.current!
    image.onload = () => {
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d')?.drawImage(image, 0, 0)
    }
    image.src = companion
    return () => {
      image.onload = null
    }
  }, [])
  return <canvas ref={ref} className="lyr-companion" aria-hidden="true" />
}
